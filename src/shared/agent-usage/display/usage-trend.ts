import {
  buildUsageReadingSeriesKey,
  normalizeUsageReadingAccountKey,
  type UsageReadingPoint,
  type UsageReadingsSnapshot
} from '../rate-limits/usage-readings-types'
import { clampUsedPercent, type UsagePercentageDisplay } from './usage-percentage-display'

const MIN_MS = 60_000
const HOUR_MS = 60 * MIN_MS
const REFILL_CLUSTER_MS = 5 * MIN_MS
const DAY_ONE_THRESHOLD_SHARE = 0.05
const TREND_SAMPLES = 24

export type UsageTrendAccountInput = {
  id: string
  label: string
  usedPercent: number | null
  resetsAt: number | null
  updatedAt: number
  stale: boolean
}

export type UsageTrendSample = {
  tMs: number
  pooled: number
  evenPace: number
  projected: boolean
  recorded: boolean
  perAccount: { id: string; label: string; value: number }[]
}

export type UsagePaceBucket = {
  index: number
  startMs: number
  endMs: number
  recorded: boolean
  future: boolean
  pooledBurn: number
  perAccount: { id: string; label: string; burn: number }[]
}

export type UsageRefillInfo = {
  inMs: number
  gainPercent: number
}

export type UsageWindowTrend = {
  startMs: number
  endMs: number
  nowMs: number
  windowMinutes: number
  recordedSinceMs: number | null
  isDayOne: boolean
  dottedOrigin: UsageTrendSample | null
  samples: UsageTrendSample[]
  projection: UsageTrendSample[]
  paceBuckets: UsagePaceBucket[]
  evenPacePerBucket: number
  nextRefill: UsageRefillInfo | null
  accountOrder: { id: string; label: string }[]
}

function toDisplayValue(usedPercent: number, display: UsagePercentageDisplay): number {
  const clamped = clampUsedPercent(usedPercent)
  return display === 'remaining' ? 100 - clamped : clamped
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

function resolveAccountSeries(
  account: UsageTrendAccountInput,
  hostId: string,
  provider: string,
  readingWindowKey: string,
  startMs: number,
  nowMs: number,
  readings: UsageReadingsSnapshot | null
): { stored: [number, number][]; all: [number, number][] } {
  const normalizedKey = normalizeUsageReadingAccountKey(account.id === 'system' ? null : account.id)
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

function computeNextRefill(
  accounts: readonly UsageTrendAccountInput[],
  nowMs: number
): UsageRefillInfo | null {
  if (accounts.length < 2) {
    return null
  }
  const futureResets = accounts
    .map((account) => account.resetsAt)
    .filter((value): value is number => value !== null && value > nowMs)
  if (futureResets.length === 0) {
    return null
  }
  const earliest = Math.min(...futureResets)
  const clustered = futureResets.filter((value) => value - earliest <= REFILL_CLUSTER_MS).length
  return {
    inMs: earliest - nowMs,
    gainPercent: Math.max(1, Math.round((clustered / accounts.length) * 100))
  }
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
}): UsageWindowTrend {
  const { hostId, provider, readingWindowKey, windowMinutes, display, nowMs, accounts, readings } =
    input
  const windowMs = Math.max(1, windowMinutes) * MIN_MS
  const validResets = accounts
    .map((a) => a.resetsAt)
    .filter((v): v is number => v !== null && v > nowMs)
    .sort((a, b) => a - b)
  const endMs =
    validResets.length > 0
      ? validResets[Math.floor(validResets.length / 2)]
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
        ? accountSeries.reduce((sum, { all }) => sum + interpolateUsedAt(all, tMs), 0) /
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

  const dottedOrigin: UsageTrendSample | null =
    isDayOne && accountSeries.length > 0
      ? {
          tMs: startMs,
          pooled: display === 'remaining' ? 100 : 0,
          evenPace: display === 'remaining' ? 100 : 0,
          projected: false,
          recorded: false,
          perAccount: accountSeries.map(({ account }) => ({
            id: account.id,
            label: account.label,
            value: display === 'remaining' ? 100 : 0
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

  // Project forward from `nowMs` to `endMs` using observed burn rate.
  const projection: UsageTrendSample[] = []
  if (accountSeries.length > 0 && endMs > nowMs) {
    const nowUsed =
      accountSeries.reduce((sum, { all }) => sum + interpolateUsedAt(all, nowMs), 0) /
      accountSeries.length
    const refStartMs = isDayOne ? startMs : solidStartMs
    const refStartUsed = isDayOne
      ? 0
      : accountSeries.reduce((sum, { all }) => sum + interpolateUsedAt(all, solidStartMs), 0) /
        accountSeries.length
    const elapsedMs = Math.max(HOUR_MS * 0.25, nowMs - refStartMs)
    const burnRatePerMs = Math.max(0, (nowUsed - refStartUsed) / elapsedMs)
    const projSteps = 8
    for (let i = 1; i <= projSteps; i += 1) {
      const tMs = Math.round(nowMs + ((endMs - nowMs) * i) / projSteps)
      const projUsed = Math.min(100, nowUsed + burnRatePerMs * (tMs - nowMs))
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
    const recorded = !future && sinceMs !== null && bEnd >= sinceMs
    const perAccount = accountSeries.map(({ account, all }) => {
      if (!recorded || sinceMs === null) {
        return { id: account.id, label: account.label, burn: 0 }
      }
      const fromMs = Math.max(bStart, sinceMs)
      const toMs = Math.min(bEnd, nowMs)
      if (toMs <= fromMs) {
        return { id: account.id, label: account.label, burn: 0 }
      }
      const delta = Math.max(0, interpolateUsedAt(all, toMs) - interpolateUsedAt(all, fromMs))
      return { id: account.id, label: account.label, burn: +(delta / denom).toFixed(1) }
    })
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
    paceBuckets,
    evenPacePerBucket: +(100 / bucketCount).toFixed(1),
    nextRefill: computeNextRefill(activeAccounts, nowMs),
    accountOrder: activeAccounts.map((a) => ({ id: a.id, label: a.label }))
  }
}
