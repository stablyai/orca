import { clampUsedPercent } from '../display/usage-percentage-display'
import { getUsageWindowSections } from '../display/usage-provider-windows'
import type { ProviderRateLimits, RateLimitWindow } from './rate-limit-types'

export const USAGE_READINGS_VERSION = 1 as const
export const USAGE_READINGS_RETENTION_DAYS = 14
export const USAGE_READINGS_RETENTION_SEC = USAGE_READINGS_RETENTION_DAYS * 24 * 60 * 60
export const LOCAL_USAGE_READINGS_HOST_ID = 'local'
export const DEFAULT_USAGE_READINGS_ACCOUNT_KEY = 'default'

/** Compact tuple: [timestampSeconds, integerUsedPercent, resetsAtSeconds | null]. */
export type UsageReadingPoint = readonly [
  tSec: number,
  usedPercent: number,
  resetsAtSec: number | null
]

export type UsageReadingSeries = {
  windowMinutes: number
  points: UsageReadingPoint[]
}

export type UsageReadingsSnapshot = {
  version: typeof USAGE_READINGS_VERSION
  series: Record<string, UsageReadingSeries>
}

export type ParsedUsageReadingSeriesKey = {
  hostId: string
  provider: string
  accountKey: string
  windowKey: string
}

function sanitizeKeySegment(segment: string): string {
  return segment.replaceAll('|', '_')
}

export function buildUsageReadingSeriesKey(
  hostId: string,
  provider: string,
  accountKey: string,
  windowKey: string
): string {
  return [
    sanitizeKeySegment(hostId),
    sanitizeKeySegment(provider),
    sanitizeKeySegment(accountKey),
    sanitizeKeySegment(windowKey)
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

export type ExtractedUsageReadingWindow = {
  windowKey: string
  window: RateLimitWindow
}

/** Extract recordable rate-limit windows using the same section keys as the usage display. */
export function extractUsageReadingWindows(
  limits: ProviderRateLimits
): ExtractedUsageReadingWindow[] {
  const bucketIdsByName = new Map<string, string>()
  if (limits.buckets) {
    for (const bucket of limits.buckets) {
      if (bucket.id && !bucketIdsByName.has(bucket.name)) {
        bucketIdsByName.set(bucket.name, bucket.id)
      }
    }
  }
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
    const windowKey =
      section.kind === 'bucket' ? (bucketIdsByName.get(section.name) ?? section.name) : section.kind
    if (!windowKey || seen.has(windowKey)) {
      continue
    }
    seen.add(windowKey)
    result.push({ windowKey, window: section.window })
  }
  return result
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

export function parseUsageReadingsSnapshot(
  raw: unknown
): { snapshot: UsageReadingsSnapshot; sanitized: boolean } | null {
  if (!isPlainRecord(raw) || raw.version !== USAGE_READINGS_VERSION || !isPlainRecord(raw.series)) {
    return null
  }
  const series: Record<string, UsageReadingSeries> = {}
  let sanitized = false
  for (const [key, rawSeries] of Object.entries(raw.series)) {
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
    if (validPoints.length > 0) {
      series[key] = { windowMinutes: Math.round(windowMinutes), points: validPoints }
    } else {
      sanitized = true
    }
  }
  return { snapshot: { version: USAGE_READINGS_VERSION, series }, sanitized }
}
