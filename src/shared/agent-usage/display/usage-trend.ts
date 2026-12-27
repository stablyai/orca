import {
  buildUsageReadingSeriesKey,
  normalizeUsageReadingAccountKey,
  type UsageReadingPoint,
  type UsageReadingsSnapshot
} from '../rate-limits/usage-readings-types'
import { clampUsedPercent, type UsagePercentageDisplay } from './usage-percentage-display'
import {
  computeBucketBurn,
  expandResets,
  findResetDrops,
  lastUsedAt,
  type SeriesPoint
} from './usage-trend-interpolation'
import {
  computeUsageNextRefill,
  type UsagePaceBucket,
  type UsageTrendAccountInput,
  type UsageTrendReset,
  type UsageTrendSample,
  type UsageWindowTrend
} from './usage-details-view'
export type * from './usage-details-view'

const MIN_MS = 60_000
const DAY_MS = 24 * 60 * MIN_MS
export const USAGE_TREND_RANGE_MINUTES = 7 * 24 * 60
const RANGE_MS = USAGE_TREND_RANGE_MINUTES * MIN_MS
const SAMPLE_STEP_MS = 60 * MIN_MS
const DAY_ONE_THRESHOLD_SHARE = 0.05
// Below this reading span an account line is a lone dot on Now; a fifth of the window keeps 5h lines.
const MIN_HISTORY_MS = 3 * 60 * MIN_MS
const MIN_HISTORY_WINDOW_SHARE = 0.2

function toDisplayValue(usedPercent: number, display: UsagePercentageDisplay): number {
  return display === 'remaining'
    ? 100 - clampUsedPercent(usedPercent)
    : clampUsedPercent(usedPercent)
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
  const series = account.readingsAccountId === null ? undefined : readings?.series[seriesKey]
  const lastRaw = series?.points.at(-1)
  const rawPoints: readonly UsageReadingPoint[] =
    series?.readSec !== undefined && lastRaw
      ? [...series.points, [series.readSec, lastRaw[1], lastRaw[2]]]
      : (series?.points ?? [])
  const stored: SeriesPoint[] = []
  let before: SeriesPoint | null = null
  for (const [tSec, used, resetsAtSec] of rawPoints) {
    const tMs = tSec * 1000
    const point: SeriesPoint = [
      tMs,
      clampUsedPercent(used),
      resetsAtSec !== null ? resetsAtSec * 1000 : null
    ]
    if (tMs < startMs) {
      before = point
    } else if (tMs <= nowMs) {
      stored.push(point)
    }
  }
  // Why: the last reading before the range lets a line start at the left edge.
  if (before) {
    stored.unshift(before)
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

/** The last 7 days of each account's readings, plus pace buckets for the agent's own window. */
export function buildUsageWindowTrend(input: {
  hostId: string
  provider: string
  readingWindowKey: string
  windowMinutes: number
  display: UsagePercentageDisplay
  nowMs: number
  accounts: readonly UsageTrendAccountInput[]
  readings: UsageReadingsSnapshot | null
}): UsageWindowTrend {
  const { hostId, provider, readingWindowKey, windowMinutes, display, nowMs, accounts, readings } =
    input
  const windowMs = Math.max(1, Number.isFinite(windowMinutes) ? windowMinutes : 1) * MIN_MS
  const minHistoryMs = Math.min(MIN_HISTORY_MS, windowMs * MIN_HISTORY_WINDOW_SHARE)
  const activeAccounts = accounts.filter(
    (a) => a.usedPercent !== null && Number.isFinite(a.usedPercent)
  )
  const startMs = nowMs - RANGE_MS
  const accountSeries = activeAccounts
    .map((account) => ({
      account,
      ...resolveAccountSeries(account, hostId, provider, readingWindowKey, startMs, nowMs, readings)
    }))
    .map((entry) => ({ ...entry, firstMs: entry.all[0]?.[0] ?? nowMs }))
  const firstStoredTimes = accountSeries
    .map((entry) => entry.stored[0]?.[0] ?? null)
    .filter((v): v is number => v !== null)
  const recordedSinceMs = firstStoredTimes.length > 0 ? Math.min(...firstStoredTimes) : null
  const isDayOne =
    recordedSinceMs === null || recordedSinceMs > startMs + RANGE_MS * DAY_ONE_THRESHOLD_SHARE

  const resets: UsageTrendReset[] = accountSeries.flatMap(({ account, all }) =>
    findResetDrops(all)
      .filter(([tMs]) => tMs > startMs && tMs <= nowMs)
      .map(([tMs, used]) => ({
        accountId: account.id,
        label: account.label,
        tMs,
        value: Math.round(toDisplayValue(used, display))
      }))
  )

  const buildSample = (tMs: number): UsageTrendSample => {
    // Why: an account's line starts at its first reading, never stretched back before it.
    const present = accountSeries.filter((entry) => entry.firstMs <= tMs)
    // Why: pooled starts once every account has a reading, so a newly seen account can't make it jump;
    // readings are stored only when usage moves, so each holds until the next.
    const pooled =
      present.length === accountSeries.length && present.length > 0
        ? Math.round(
            toDisplayValue(
              present.reduce((sum, { all }) => sum + lastUsedAt(all, tMs), 0) / present.length,
              display
            )
          )
        : null
    return {
      tMs,
      pooled,
      perAccount: present.map(({ account, all }) => ({
        id: account.id,
        label: account.label,
        value: Math.round(toDisplayValue(lastUsedAt(all, tMs), display))
      }))
    }
  }
  const samples: UsageTrendSample[] = []
  if (accountSeries.length > 0) {
    const sampleStartMs = Math.max(startMs, Math.min(...accountSeries.map((e) => e.firstMs)))
    const times = new Set<number>([sampleStartMs, nowMs])
    for (let tMs = sampleStartMs + SAMPLE_STEP_MS; tMs < nowMs; tMs += SAMPLE_STEP_MS) {
      times.add(tMs)
    }
    for (const { firstMs } of accountSeries) {
      if (firstMs > sampleStartMs) {
        times.add(firstMs)
      }
    }
    // Why: sampling both sides of each reset draws its drop as a cliff, not a slope.
    for (const reset of resets) {
      times.add(Math.max(sampleStartMs, reset.tMs - 1))
      times.add(reset.tMs)
    }
    for (const tMs of [...times].sort((a, b) => a - b)) {
      samples.push(buildSample(tMs))
    }
  }

  // Pace: 5 hourly buckets of the current window for <=6h, else 7 daily buckets of the same 7 days.
  const shortWindow = windowMinutes <= 360
  const soonestReset = activeAccounts
    .map((a) => a.resetsAt)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > nowMs)
    .sort((a, b) => a - b)[0]
  const paceEndMs = shortWindow ? (soonestReset ?? nowMs + windowMs * 0.25) : nowMs
  const bucketCount = shortWindow ? 5 : 7
  const bucketSpanMs = shortWindow ? windowMs / bucketCount : DAY_MS
  const paceStartMs = paceEndMs - bucketSpanMs * bucketCount
  const paceBuckets: UsagePaceBucket[] = []
  const denom = Math.max(1, accountSeries.length)
  for (let i = 0; i < bucketCount; i += 1) {
    const bStart = paceStartMs + bucketSpanMs * i
    const bEnd = paceStartMs + bucketSpanMs * (i + 1)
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
    endMs: nowMs,
    nowMs,
    windowMinutes,
    recordedSinceMs,
    isDayOne,
    samples,
    resets,
    paceBuckets,
    evenPacePerBucket: +((100 * bucketSpanMs) / windowMs).toFixed(1),
    nextRefill: computeUsageNextRefill(activeAccounts, nowMs),
    accountOrder: accountSeries.map(({ account, all }) => ({
      id: account.id,
      label: account.label,
      hasHistory: all.length > 1 && all.at(-1)![0] - all[0][0] >= minHistoryMs
    }))
  }
}
