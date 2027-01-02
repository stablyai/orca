import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../agent-accounts/host-system-default-usage'
import { clampUsedPercent } from '../display/usage-percentage-display'
import { getUsageWindowSections } from '../display/usage-provider-windows'
import type { ProviderRateLimits, RateLimitWindow } from './rate-limit-types'
import { isPlainRecord } from '../../validation/plain-record'

const USAGE_READINGS_VERSION = 1 as const
const USAGE_READINGS_RETENTION_DAYS = 14
export const USAGE_READINGS_RETENTION_SEC = USAGE_READINGS_RETENTION_DAYS * 24 * 60 * 60
export const MAX_FUTURE_CLOCK_SKEW_SEC = 5 * 60
/** Bound worst-case JSON size (<1.5 MB) well below the 2 MB load cap. */
export const MAX_POINTS_PER_SERIES = 400
export const MAX_SERIES_COUNT = 128
const RESET_CHANGE_TOLERANCE_SEC = 60

export function hasUsageReadingResetChanged(previous: number | null, next: number | null): boolean {
  if (previous === null || next === null) {
    return previous !== next
  }
  return Math.abs(next - previous) >= RESET_CHANGE_TOLERANCE_SEC
}

export function pruneUsageReadingsSnapshot(
  snapshot: UsageReadingsSnapshot,
  nowSec: number
): boolean {
  const cutoffSec = nowSec - USAGE_READINGS_RETENTION_SEC
  const maxAllowedSec = nowSec + MAX_FUTURE_CLOCK_SKEW_SEC
  let changed = false
  for (const [key, entry] of Object.entries(snapshot.series)) {
    const kept = entry.points.filter((point) => point[0] >= cutoffSec && point[0] <= maxAllowedSec)
    if (kept.length === 0) {
      delete snapshot.series[key]
      changed = true
    } else if (kept.length !== entry.points.length) {
      entry.points = kept
      changed = true
    }
  }
  return changed
}

export function cloneUsageReadingsSnapshot(
  snapshot: UsageReadingsSnapshot,
  hostId?: string
): UsageReadingsSnapshot {
  const targetHost = hostId !== undefined ? sanitizeUsageReadingKeySegment(hostId) : undefined
  const series: Record<string, UsageReadingSeries> = {}
  for (const [key, entry] of Object.entries(snapshot.series)) {
    if (targetHost !== undefined) {
      const parsed = parseUsageReadingSeriesKey(key)
      if (!parsed || parsed.hostId !== targetHost) {
        continue
      }
    }
    series[key] = {
      windowMinutes: entry.windowMinutes,
      points: entry.points.map(([t, u, r]) => [t, u, r] as const)
    }
  }
  return { version: USAGE_READINGS_VERSION, series }
}
export const LOCAL_USAGE_READINGS_HOST_ID = 'local'
const DEFAULT_USAGE_READINGS_ACCOUNT_KEY = 'default'
const SYSTEM_DEFAULT_ACCOUNT_IDS = new Set<string>(Object.values(HOST_SYSTEM_DEFAULT_USAGE_IDS))

export function normalizeUsageReadingAccountKey(raw: string | null | undefined): string {
  const trimmed = raw?.trim()
  return !trimmed || SYSTEM_DEFAULT_ACCOUNT_IDS.has(trimmed)
    ? DEFAULT_USAGE_READINGS_ACCOUNT_KEY
    : trimmed
}

export function resolveUsageReadingAccountKey(
  limits: ProviderRateLimits,
  explicitAccountKey?: string | null
): string {
  // Only Antigravity stores opaque internal IDs in usageMetadata.account.id; other providers put usernames there.
  const metadataAccountId =
    limits.provider === 'antigravity' ? limits.usageMetadata?.account?.id : null
  return normalizeUsageReadingAccountKey(
    explicitAccountKey ?? limits.usageMetadata?.readingAccount?.accountId ?? metadataAccountId
  )
}

/** Compact tuple: [timestampSeconds, integerUsedPercent, resetsAtSeconds | null]. */
export type UsageReadingPoint = readonly [
  tSec: number,
  usedPercent: number,
  resetsAtSec: number | null
]

type UsageReadingSeries = {
  windowMinutes: number
  points: UsageReadingPoint[]
}

export type UsageReadingsSnapshot = {
  version: typeof USAGE_READINGS_VERSION
  series: Record<string, UsageReadingSeries>
  /** Claude's last answer about each account's plan; no token or email. */
  plans?: Record<string, SavedAccountPlan>
}

export type SavedAccountPlan = { login: string; plan?: string; askedAt: number }

type ParsedUsageReadingSeriesKey = {
  hostId: string
  provider: string
  accountKey: string
  windowKey: string
}

export function sanitizeUsageReadingKeySegment(segment: string): string {
  return segment.replaceAll('|', '_')
}

export function buildUsageReadingSeriesKey(
  hostId: string,
  provider: string,
  accountKey: string,
  windowKey: string
): string {
  return [
    sanitizeUsageReadingKeySegment(hostId),
    sanitizeUsageReadingKeySegment(provider),
    sanitizeUsageReadingKeySegment(accountKey),
    sanitizeUsageReadingKeySegment(windowKey)
  ].join('|')
}

export function parseUsageReadingSeriesKey(key: string): ParsedUsageReadingSeriesKey | null {
  const parts = key.split('|')
  if (parts.length !== 4 || parts.some((part) => part.length === 0)) {
    return null
  }
  return {
    hostId: parts[0],
    provider: parts[1],
    accountKey: parts[2],
    windowKey: parts[3]
  }
}

export function createEmptyUsageReadingsSnapshot(): UsageReadingsSnapshot {
  return {
    version: USAGE_READINGS_VERSION,
    series: {}
  }
}

type ExtractedUsageReadingWindow = {
  windowKey: string
  window: RateLimitWindow
}

/** Extract recordable rate-limit windows using the same section keys as the usage display. */
export function extractUsageReadingWindows(
  limits: ProviderRateLimits
): ExtractedUsageReadingWindow[] {
  const result: ExtractedUsageReadingWindow[] = []
  const seen = new Set<string>()
  for (const section of getUsageWindowSections(limits)) {
    if (!section.window) {
      continue
    }
    const { usedPercent, windowMinutes } = section.window
    if (!Number.isFinite(usedPercent) || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
      continue
    }
    const windowKey = section.kind === 'bucket' ? (section.window.id ?? section.name) : section.kind
    if (!windowKey || seen.has(windowKey)) {
      continue
    }
    seen.add(windowKey)
    result.push({ windowKey, window: section.window })
  }
  return result
}

function parseUsageReadingPoint(raw: unknown): UsageReadingPoint | null {
  if (!Array.isArray(raw) || raw.length !== 3) {
    return null
  }
  const [tSec, usedPercent, resetsAtSec] = raw
  if (
    typeof tSec !== 'number' ||
    !Number.isFinite(tSec) ||
    tSec <= 0 ||
    typeof usedPercent !== 'number' ||
    !Number.isFinite(usedPercent)
  ) {
    return null
  }
  if (
    resetsAtSec !== null &&
    (typeof resetsAtSec !== 'number' || !Number.isFinite(resetsAtSec) || resetsAtSec <= 0)
  ) {
    return null
  }
  return [
    Math.floor(tSec),
    clampUsedPercent(usedPercent),
    resetsAtSec === null ? null : Math.floor(resetsAtSec)
  ]
}

// Without a stored reset time, only a drop this large reads as a window reset (matches the trend reader).
const RESET_DROP_POINTS = 25

/**
 * Bounds a series to MAX_POINTS_PER_SERIES points without shortening its history: the newest quarter stays as is,
 * older points thin to the last one per equal time bucket, and both sides of every reset are kept.
 */
export function thinUsageReadingPoints(points: readonly UsageReadingPoint[]): UsageReadingPoint[] {
  const max = MAX_POINTS_PER_SERIES
  if (points.length <= max) {
    return [...points]
  }
  const recentStart = points.length - Math.floor(max / 4)
  // Why: the oldest point keeps the series' start, so thinning never shortens its history.
  const keep = new Set<number>([0])
  for (let i = recentStart; i < points.length; i += 1) {
    keep.add(i)
  }
  for (let i = 1; i <= recentStart; i += 1) {
    const [prevSec, prevUsed, prevReset] = points[i - 1]
    const [sec, used, reset] = points[i]
    // Why: same rule as the trend reader; a reset time appearing or vanishing is not a reset.
    const storedReset =
      prevReset !== null &&
      reset !== null &&
      prevReset > prevSec &&
      sec >= prevReset &&
      hasUsageReadingResetChanged(prevReset, reset)
    if (storedReset || used < prevUsed - RESET_DROP_POINTS) {
      keep.add(i - 1)
      keep.add(i)
    }
  }
  const budget = max - keep.size
  if (budget > 0) {
    // Why: usage only rises inside a window, so each bucket's last point keeps its peak and burn.
    const firstSec = points[0][0]
    const bucketSec = Math.max(1, (points[recentStart][0] - firstSec) / budget)
    const lastInBucket = new Map<number, number>()
    for (let i = 0; i < recentStart; i += 1) {
      lastInBucket.set(Math.floor((points[i][0] - firstSec) / bucketSec), i)
    }
    for (const i of lastInBucket.values()) {
      keep.add(i)
      if (keep.size === max) {
        break
      }
    }
  }
  const kept = [...keep].sort((a, b) => a - b).map((i) => points[i])
  // Why: if resets alone overflow the bound, keep the start and the newest readings.
  return budget < 0 ? [kept[0], ...kept.slice(kept.length - max + 1)] : kept
}

export function parseUsageReadingsSnapshot(
  raw: unknown
): { snapshot: UsageReadingsSnapshot; sanitized: boolean } | null {
  if (!isPlainRecord(raw) || raw.version !== USAGE_READINGS_VERSION || !isPlainRecord(raw.series)) {
    return null
  }
  const series: Record<string, UsageReadingSeries> = {}
  let sanitized = false
  for (const [key, rawSeries] of Object.entries(raw.series)) {
    if (Object.keys(series).length >= MAX_SERIES_COUNT) {
      sanitized = true
      break
    }
    if (!parseUsageReadingSeriesKey(key) || !isPlainRecord(rawSeries)) {
      sanitized = true
      continue
    }
    const { windowMinutes, points } = rawSeries
    if (
      typeof windowMinutes !== 'number' ||
      !Number.isFinite(windowMinutes) ||
      windowMinutes <= 0 ||
      !Array.isArray(points)
    ) {
      sanitized = true
      continue
    }
    const validPoints: UsageReadingPoint[] = []
    for (const rawPoint of points) {
      const point = parseUsageReadingPoint(rawPoint)
      if (point) {
        validPoints.push(point)
      } else {
        sanitized = true
      }
    }
    const boundedPoints = thinUsageReadingPoints(validPoints)
    if (boundedPoints.length < validPoints.length) {
      sanitized = true
    }
    if (boundedPoints.length > 0) {
      series[key] = { windowMinutes: Math.max(1, Math.round(windowMinutes)), points: boundedPoints }
    } else {
      sanitized = true
    }
  }
  const plans = Object.entries(isPlainRecord(raw.plans) ? raw.plans : {}).filter(
    (entry): entry is [string, SavedAccountPlan] =>
      isPlainRecord(entry[1]) &&
      typeof entry[1].login === 'string' &&
      typeof entry[1].askedAt === 'number' &&
      (entry[1].plan === undefined || typeof entry[1].plan === 'string')
  )
  return {
    snapshot: {
      version: USAGE_READINGS_VERSION,
      series,
      ...(plans.length > 0 ? { plans: Object.fromEntries(plans) } : {})
    },
    sanitized
  }
}
