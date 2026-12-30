import { validResetAt } from '../rate-limits/rate-limit-reset-format'
import { clampUsedPercent, type UsagePercentageDisplay } from './usage-percentage-display'

const SECOND_MS = 1_000
const MINUTE_MS = 60_000

export type UsagePaceWindow = {
  usedPercent?: number
  windowMinutes?: number | null
  windowSeconds?: number | null
  windowDurationMs?: number | null
  resetsAt: number | null | undefined
}

export type UsagePaceStatus = 'ahead' | 'behind' | 'on-pace'

export type UsagePace = {
  /** Fraction of the window elapsed, clamped to [0, 1]. */
  elapsedRatio: number
  /** Linear pace marker position in percent (0–100) matching the active display mode. */
  markerPercent: number
  /** Rounded expected pace percentage (0–100) matching the active display mode. */
  expectedPercent: number
  /** Rounded expected consumed percentage (0–100), independent of display mode. */
  expectedUsedPercent: number
  /** Absolute percentage-point difference between actual and expected usage, when usedPercent is finite. */
  deltaPercent: number | null
  /** Whether actual consumption is ahead of, behind, or on the linear pace. */
  status: UsagePaceStatus | null
}

/** Resolve positive window duration in ms from explicit ms/seconds or standard windowMinutes; null when unknown. */
export function resolveUsageWindowDurationMs(window: UsagePaceWindow): number | null {
  if (
    typeof window.windowDurationMs === 'number' &&
    Number.isFinite(window.windowDurationMs) &&
    window.windowDurationMs > 0
  ) {
    return window.windowDurationMs
  }
  if (
    typeof window.windowSeconds === 'number' &&
    Number.isFinite(window.windowSeconds) &&
    window.windowSeconds > 0
  ) {
    return window.windowSeconds * SECOND_MS
  }
  if (
    typeof window.windowMinutes === 'number' &&
    Number.isFinite(window.windowMinutes) &&
    window.windowMinutes > 0
  ) {
    return window.windowMinutes * MINUTE_MS
  }
  return null
}

/** Linear time-based pace for a quota window; null when duration is unknown or reset is missing/expired. */
export function computeUsagePace(
  window: UsagePaceWindow | null | undefined,
  now: number,
  display: UsagePercentageDisplay = 'used'
): UsagePace | null {
  if (!window || !Number.isFinite(now)) {
    return null
  }
  const durationMs = resolveUsageWindowDurationMs(window)
  if (durationMs === null) {
    return null
  }
  const resetsAt = validResetAt(window.resetsAt)
  if (resetsAt === null || resetsAt <= now) {
    return null
  }

  const rawElapsedRatio = 1 - (resetsAt - now) / durationMs
  const elapsedRatio = Math.min(1, Math.max(0, rawElapsedRatio))
  const markerPercent =
    Math.round((display === 'used' ? elapsedRatio : 1 - elapsedRatio) * 10_000) / 100
  const expectedUsedPercent = Math.round(elapsedRatio * 100)
  const expectedPercent = display === 'used' ? expectedUsedPercent : 100 - expectedUsedPercent

  if (typeof window.usedPercent !== 'number' || !Number.isFinite(window.usedPercent)) {
    return {
      elapsedRatio,
      markerPercent,
      expectedPercent,
      expectedUsedPercent,
      deltaPercent: null,
      status: null
    }
  }

  const actualUsedPercent = clampUsedPercent(window.usedPercent)
  const diff = actualUsedPercent - expectedUsedPercent
  return {
    elapsedRatio,
    markerPercent,
    expectedPercent,
    expectedUsedPercent,
    deltaPercent: Math.abs(diff),
    status: diff > 0 ? 'ahead' : diff < 0 ? 'behind' : 'on-pace'
  }
}
