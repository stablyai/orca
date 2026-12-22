import { validResetAt } from '../rate-limits/rate-limit-reset-format'
import { getDisplayedUsagePercentage } from './usage-percentage-display'

export type UsageWindowPace = 'under_pace' | 'on_pace' | 'over_pace'

/** Remaining share within this many points of the linear expectation counts as on pace. */
export const USAGE_PACE_TOLERANCE_PERCENT = 5

export type UsageWindowPaceReading = {
  /** Percent of the window still left, rounded the way the usage bars round it. */
  remainingPercent: number
  /** Percent that would be left if usage were spread evenly across the window; null when unknown. */
  expectedRemainingPercent: number | null
  pace: UsageWindowPace | null
  /** The reset time has passed since this reading, so it describes the previous window. */
  resetPassed: boolean
}

type PaceWindow = {
  usedPercent: number
  windowMinutes: number
  resetsAt: number | null
}

/**
 * Compares what is left of a window with an even spend across it: under pace has more left
 * than expected, over pace less. Pace is null when the window length or reset time is unknown
 * or the reset has already passed.
 */
export function getUsageWindowPace(window: PaceWindow, now: number): UsageWindowPaceReading {
  const remainingPercent = getDisplayedUsagePercentage(window.usedPercent, 'remaining')
  const resetsAt = validResetAt(window.resetsAt)
  const durationMs = window.windowMinutes * 60_000
  if (resetsAt === null) {
    return { remainingPercent, expectedRemainingPercent: null, pace: null, resetPassed: false }
  }
  const msLeft = resetsAt - now
  // Why before the duration check: unknown-length windows (Antigravity buckets) still expire.
  if (msLeft <= 0 || !(durationMs > 0)) {
    return {
      remainingPercent,
      expectedRemainingPercent: null,
      pace: null,
      resetPassed: msLeft <= 0
    }
  }
  // A reset farther out than one window means the window has not started draining yet.
  const share = Math.min(msLeft, durationMs) / durationMs
  const expectedRemainingPercent = Math.round(share * 1000) / 10
  const ahead = remainingPercent - expectedRemainingPercent
  const pace: UsageWindowPace =
    ahead > USAGE_PACE_TOLERANCE_PERCENT
      ? 'under_pace'
      : ahead < -USAGE_PACE_TOLERANCE_PERCENT
        ? 'over_pace'
        : 'on_pace'
  return { remainingPercent, expectedRemainingPercent, pace, resetPassed: false }
}
