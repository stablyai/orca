import {
  buildUsageReadingSeriesKey,
  normalizeUsageReadingAccountKey,
  type UsageReadingPoint,
  type UsageReadingsSnapshot
} from '../rate-limits/usage-readings-types'
import { clampUsedPercent, type UsagePercentageDisplay } from './usage-percentage-display'
import { estimateWindowRunOut, type UsageRunOutEstimate } from './usage-run-out'
import {
  computeBucketBurn,
  expandResets,
  interpolateUsedAt,
  type SeriesPoint
} from './usage-trend-interpolation'
import {
  computeUsageNextRefill,
  type UsagePaceBucket,
  type UsageTrendAccountInput,
  type UsageTrendSample,
  type UsageWindowTrend
} from './usage-details-view'
export type * from './usage-details-view'

const MIN_MS = 60_000
const DAY_ONE_THRESHOLD_SHARE = 0.05
const TREND_SAMPLES = 24
// Below this reading span an account line is a lone dot on Now; a fifth of the window keeps 5h lines.
const MIN_HISTORY_MS = 3 * 60 * MIN_MS
const MIN_HISTORY_WINDOW_SHARE = 0.2

function toDisplayValue(usedPercent: number, display: UsagePercentageDisplay): number {
  return display === 'remaining'
    ? 100 - clampUsedPercent(usedPercent)
    : clampUsedPercent(usedPercent)
}

/** Even-pace value at tMs for a pace line that is 0% at paceStartMs and 100% one window later. */
export function usageEvenPaceAt(
  tMs: number,
  paceStartMs: number,
  windowMs: number,
  display: UsagePercentageDisplay
): number {
  const share = Math.max(0, Math.min(1, (tMs - paceStartMs) / Math.max(1, windowMs)))
  return Math.round((display === 'remaining' ? 1 - share : share) * 100)
}

function resolveAccountSeries(
  account: UsageTrendAccountInput,
  hostId: string,
  provider: string,
  readingWindowKey: string,
  startMs: number,
  nowMs: number,
  readings: UsageReadingsSnapshot | null
): { stored: [number, number][]; all: [number, number][] } {
  const readingsId = account.readingsAccountId ?? account.id
  const normalizedKey = normalizeUsageReadingAccountKey(readingsId === 'system' ? null : readingsId)
  const seriesKey = buildUsageReadingSeriesKey(hostId, provider, normalizedKey, readingWindowKey)
  const rawPoints: readonly UsageReadingPoint[] = readings?.series[seriesKey]?.points ?? []
  const stored: SeriesPoint[] = []
  for (const [tSec, used, resetsAtSec] of rawPoints) {
    const tMs = tSec * 1000
    if (tMs >= startMs && tMs <= nowMs) {
      stored.push([tMs, clampUsedPercent(used), resetsAtSec !== null ? resetsAtSec * 1000 : null])
    }
  }
  const all = [...stored]
  if (account.usedPercent !== null) {
    const live: SeriesPoint = [nowMs, clampUsedPercent(account.usedPercent), account.resetsAt]
    const last = all.at(-1)
    if (!last || nowMs > last[0]) {
      all.push(live)
    } else if (nowMs === last[0]) {
      all[all.length - 1] = live
    }
  }
  return { stored: stored.map(([tMs, used]) => [tMs, used]), all: expandResets(all) }
}

/** Each account's own elapsed share, clamped and averaged, the same way the pooled ring does it. */
function meanAccountElapsedShare(
  accounts: readonly UsageTrendAccountInput[],
  windowMs: number,
  nowMs: number
): number | null {
  if (accounts.length === 0 || accounts.some((a) => !Number.isFinite(a.resetsAt ?? Number.NaN))) {
    return null
  }
  const shares = accounts.map((a) => Math.max(0, Math.min(1, 1 - (a.resetsAt! - nowMs) / windowMs)))
  return shares.reduce((sum, share) => sum + share, 0) / shares.length
}

export function buildUsageWindowTrend(input: {
  hostId: string
  provider: string
  readingWindowKey: string
  windowMinutes: number
  display: UsagePercentageDisplay
  nowMs: number
  accounts: readonly UsageTrendAccountInput[]
  readings: UsageReadingsSnapshot | null
  estimate?: UsageRunOutEstimate
  meanElapsedShare?: number | null
}): UsageWindowTrend {
  const { hostId, provider, readingWindowKey, windowMinutes, display, nowMs, accounts, readings } =
    input
  const windowMs = Math.max(1, Number.isFinite(windowMinutes) ? windowMinutes : 1) * MIN_MS
  const minHistoryMs = Math.min(MIN_HISTORY_MS, windowMs * MIN_HISTORY_WINDOW_SHARE)
  const activeAccounts = accounts.filter(
    (a) => a.usedPercent !== null && Number.isFinite(a.usedPercent)
  )
  const validResets = activeAccounts
    .map((a) => a.resetsAt)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > nowMs)
    .sort((a, b) => a - b)
  // Why: the window ends at the soonest reset, the same reset the next-refill footer names.
  const endMs = validResets[0] ?? nowMs + windowMs * 0.25
  const startMs = endMs - windowMs
  const meanElapsed =
    input.meanElapsedShare !== undefined
      ? input.meanElapsedShare
      : meanAccountElapsedShare(activeAccounts, windowMs, nowMs)
  // Why: pooled pace starts where the caption's mean elapsed share puts 0%, so usage sits
  // above the pace line exactly when the caption says it runs out.
  const evenPaceStartMs = meanElapsed !== null ? nowMs - meanElapsed * windowMs : startMs
  const evenPaceAt = (tMs: number): number =>
    usageEvenPaceAt(tMs, evenPaceStartMs, windowMs, display)

  const accountSeries = activeAccounts.map((account) => ({
    account,
    ...resolveAccountSeries(account, hostId, provider, readingWindowKey, startMs, nowMs, readings)
  }))
  const firstStoredTimes = accountSeries
    .map((entry) => entry.stored[0]?.[0] ?? null)
    .filter((v): v is number => v !== null)
  const recordedSinceMs = firstStoredTimes.length > 0 ? Math.min(...firstStoredTimes) : null

  const isDayOne =
    recordedSinceMs === null || recordedSinceMs > startMs + windowMs * DAY_ONE_THRESHOLD_SHARE
  const solidStartMs = recordedSinceMs ?? nowMs

  const buildSample = (tMs: number, projected: boolean, recorded: boolean): UsageTrendSample => {
    const perAccount = accountSeries.map(({ account, all }) => ({
      id: account.id,
      label: account.label,
      value: Math.round(toDisplayValue(interpolateUsedAt(all, tMs), display))
    }))
    const meanUsed =
      accountSeries.length > 0
        ? accountSeries.reduce((s, { all }) => s + interpolateUsedAt(all, tMs), 0) /
          accountSeries.length
        : 0
    return {
      tMs,
      pooled: Math.round(toDisplayValue(meanUsed, display)),
      evenPace: evenPaceAt(tMs),
      projected,
      recorded,
      perAccount
    }
  }
  const startVal = display === 'remaining' ? 100 : 0
  const dottedOrigin: UsageTrendSample | null =
    isDayOne && accountSeries.length > 0
      ? {
          tMs: startMs,
          pooled: startVal,
          evenPace: startVal,
          projected: false,
          recorded: false,
          perAccount: accountSeries.map(({ account }) => ({
            id: account.id,
            label: account.label,
            value: startVal
          }))
        }
      : null

  const samples: UsageTrendSample[] = []
  if (accountSeries.length > 0) {
    const sampleSpan = Math.max(0, nowMs - solidStartMs)
    const steps = sampleSpan > 0 ? TREND_SAMPLES : 0
    for (let i = 0; i <= steps; i += 1) {
      const tMs = steps === 0 ? nowMs : Math.round(solidStartMs + (sampleSpan * i) / steps)
      samples.push(buildSample(tMs, false, true))
    }
  }

  // Project forward using the exact same average-rate estimate as RunOutCaption.
  const projection: UsageTrendSample[] = []
  let runOutAtMs: number | null = null
  if (accountSeries.length > 0 && endMs > nowMs) {
    const nowUsed =
      accountSeries.reduce((sum, { all }) => sum + interpolateUsedAt(all, nowMs), 0) /
      accountSeries.length
    const estimate =
      input.estimate ??
      estimateWindowRunOut({
        memberCount: accountSeries.length,
        pooledUsedPercent: nowUsed,
        windowMinutes,
        meanElapsedShare: meanElapsed,
        soonestResetAt: validResets[0] ?? null,
        now: nowMs
      })
    const pushLinear = (targetMs: number, targetUsed: number): void => {
      for (let i = 1; i <= 8; i += 1) {
        const tMs = Math.round(nowMs + ((targetMs - nowMs) * i) / 8)
        const projUsed = nowUsed + ((targetUsed - nowUsed) * i) / 8
        projection.push({
          tMs,
          pooled: Math.round(toDisplayValue(projUsed, display)),
          evenPace: evenPaceAt(tMs),
          projected: true,
          recorded: false,
          perAccount: []
        })
      }
    }
    // Why: the caption's rate, cut at the soonest reset or the run-out point if that comes first.
    const ratePerMs =
      meanElapsed !== null && meanElapsed > 0 ? nowUsed / (meanElapsed * windowMs) : null
    if (estimate.kind === 'out' && estimate.at <= endMs) {
      runOutAtMs = Math.max(nowMs + 1, estimate.at)
      pushLinear(runOutAtMs, 100)
    } else if ((estimate.kind === 'out' || estimate.kind === 'lasts') && ratePerMs !== null) {
      pushLinear(endMs, Math.min(100, nowUsed + ratePerMs * (endMs - nowMs)))
    } else if (estimate.kind === 'limit') {
      pushLinear(endMs, 100)
    }
  }

  // Pace buckets: 5 hourly for <=6h, 7 daily for <=7d, 7 equal spans for monthly.
  const bucketCount = windowMinutes <= 360 ? 5 : 7
  const bucketSpanMs = windowMs / bucketCount
  const paceBuckets: UsagePaceBucket[] = []
  const denom = Math.max(1, accountSeries.length)
  for (let i = 0; i < bucketCount; i += 1) {
    const bStart = startMs + bucketSpanMs * i
    const bEnd = startMs + bucketSpanMs * (i + 1)
    const future = bStart > nowMs
    const sinceMs = recordedSinceMs
    const recorded = !future && sinceMs !== null && bEnd > sinceMs
    const perAccount = accountSeries.map(({ account, all }) => ({
      id: account.id,
      label: account.label,
      burn:
        recorded && sinceMs !== null
          ? +(
              computeBucketBurn(all, Math.max(bStart, sinceMs), Math.min(bEnd, nowMs)) / denom
            ).toFixed(1)
          : 0
    }))
    const pooledBurn = +perAccount.reduce((sum, item) => sum + item.burn, 0).toFixed(1)
    paceBuckets.push({
      index: i,
      startMs: bStart,
      endMs: bEnd,
      recorded,
      future,
      pooledBurn,
      perAccount
    })
  }

  return {
    startMs,
    endMs,
    nowMs,
    evenPaceStartMs,
    windowMinutes,
    recordedSinceMs,
    isDayOne,
    dottedOrigin,
    samples,
    projection,
    runOutAtMs,
    paceBuckets,
    evenPacePerBucket: +(100 / bucketCount).toFixed(1),
    nextRefill: computeUsageNextRefill(activeAccounts, nowMs),
    accountOrder: accountSeries.map(({ account, all }) => ({
      id: account.id,
      label: account.label,
      hasHistory: all.length > 1 && all.at(-1)![0] - all[0][0] >= minHistoryMs
    }))
  }
}
