import {
  buildUsageReadingSeriesKey,
  normalizeUsageReadingAccountKey,
  type UsageReadingPoint,
  type UsageReadingsSnapshot
} from '../rate-limits/usage-readings-types'
import { clampUsedPercent, type UsagePercentageDisplay } from './usage-percentage-display'
import { estimateWindowRunOut, type UsageRunOutEstimate } from './usage-run-out'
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

function evenPaceAt(
  tMs: number,
  startMs: number,
  endMs: number,
  display: UsagePercentageDisplay
): number {
  const share = Math.max(0, Math.min(1, (tMs - startMs) / Math.max(1, endMs - startMs)))
  return Math.round((display === 'remaining' ? 1 - share : share) * 100)
}

function interpolateUsedAt(points: readonly [number, number][], tMs: number): number {
  if (points.length === 0) {
    return 0
  }
  if (tMs <= points[0][0]) {
    return points[0][1]
  }
  const last = points.at(-1)
  if (!last || tMs >= last[0]) {
    return last ? last[1] : 0
  }
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]
    const next = points[i]
    if (tMs <= next[0]) {
      // A drop >= 25 points indicates a window reset rather than gradual negative burn.
      if (next[1] < prev[1] - 25) {
        return next[1]
      }
      const span = Math.max(1, next[0] - prev[0])
      const ratio = (tMs - prev[0]) / span
      return prev[1] + (next[1] - prev[1]) * ratio
    }
  }
  return last[1]
}

function computeBucketBurn(
  points: readonly [number, number][],
  fromMs: number,
  toMs: number
): number {
  if (points.length === 0 || toMs <= fromMs) {
    return 0
  }
  const interior = points.filter(([t]) => t > fromMs && t < toMs)
  const samples: number[] = [
    interpolateUsedAt(points, fromMs),
    ...interior.map(([, u]) => u),
    interpolateUsedAt(points, toMs)
  ]
  let burn = 0
  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1]
    const next = samples[i]
    burn += next >= prev ? next - prev : next < prev - 10 ? next : 0
  }
  return burn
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
  const stored: [number, number][] = []
  for (const [tSec, used] of rawPoints) {
    const tMs = tSec * 1000
    if (tMs >= startMs && tMs <= nowMs) {
      stored.push([tMs, clampUsedPercent(used)])
    }
  }
  const all = [...stored]
  if (account.usedPercent !== null) {
    const liveUsed = clampUsedPercent(account.usedPercent)
    const last = all.at(-1)
    if (!last || nowMs > last[0]) {
      all.push([nowMs, liveUsed])
    } else if (nowMs === last[0]) {
      all[all.length - 1] = [nowMs, liveUsed]
    }
  }
  return { stored, all }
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
  const windowMs = Math.max(1, windowMinutes) * MIN_MS
  const minHistoryMs = Math.min(MIN_HISTORY_MS, windowMs * MIN_HISTORY_WINDOW_SHARE)
  const validResets = accounts
    .map((a) => a.resetsAt)
    .filter((v): v is number => v !== null && v > nowMs)
    .sort((a, b) => a - b)
  // Mean reset matches estimateWindowRunOut's meanResetRemainingMs so projection and caption agree.
  const endMs =
    validResets.length > 0
      ? Math.round(validResets.reduce((sum, value) => sum + value, 0) / validResets.length)
      : nowMs + windowMs * 0.25
  const startMs = endMs - windowMs

  const activeAccounts = accounts.filter((a) => a.usedPercent !== null)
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
      evenPace: evenPaceAt(tMs, startMs, endMs, display),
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
    const meanElapsed =
      input.meanElapsedShare !== undefined
        ? input.meanElapsedShare
        : Math.max(0, Math.min(1, (nowMs - startMs) / windowMs))
    const estimate =
      input.estimate ??
      estimateWindowRunOut({
        memberCount: accountSeries.length,
        pooledUsedPercent: nowUsed,
        windowMinutes,
        meanElapsedShare: meanElapsed,
        soonestResetAt: validResets[0] ?? null,
        meanResetRemainingMs: endMs - nowMs,
        now: nowMs
      })
    const pushLinear = (targetMs: number, targetUsed: number): void => {
      for (let i = 1; i <= 8; i += 1) {
        const tMs = Math.round(nowMs + ((targetMs - nowMs) * i) / 8)
        const projUsed = nowUsed + ((targetUsed - nowUsed) * i) / 8
        projection.push({
          tMs,
          pooled: Math.round(toDisplayValue(projUsed, display)),
          evenPace: evenPaceAt(tMs, startMs, endMs, display),
          projected: true,
          recorded: false,
          perAccount: []
        })
      }
    }
    if (estimate.kind === 'out') {
      runOutAtMs = Math.max(nowMs + 1, Math.min(endMs, estimate.at))
      pushLinear(runOutAtMs, 100)
    } else if (estimate.kind === 'lasts' && meanElapsed !== null && meanElapsed > 0) {
      pushLinear(endMs, Math.min(100, nowUsed / meanElapsed))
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
