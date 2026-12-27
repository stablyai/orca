// Share renderer/mobile countdown copy without platform imports.

/** The reset time when it is a representable Date (the range Intl date formatting accepts), else null. */
export function validResetAt(resetsAt: number | null | undefined): number | null {
  return resetsAt != null && Number.isFinite(new Date(resetsAt).getTime()) ? resetsAt : null
}

/** Floor durations to whole units (47m, 3h 54m, 6d 7h); nonpositive values return now for reset-specific copy. */
export function formatResetDuration(
  ms: number,
  formatUnit: (value: number, unit: 'minute' | 'hour' | 'day') => string = (value, unit) =>
    `${value}${unit === 'minute' ? 'm' : unit === 'hour' ? 'h' : 'd'}`
): string {
  if (ms <= 0) {
    return 'now'
  }
  // The last minute reads 1m: "Resets in 0m" looks like the reset already happened.
  const totalMins = Math.max(1, Math.floor(ms / 60_000))
  if (totalMins < 60) {
    return formatUnit(totalMins, 'minute')
  }
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return remHours > 0
      ? `${formatUnit(days, 'day')} ${formatUnit(remHours, 'hour')}`
      : formatUnit(days, 'day')
  }
  return mins > 0
    ? `${formatUnit(hours, 'hour')} ${formatUnit(mins, 'minute')}`
    : formatUnit(hours, 'hour')
}

/** "Resets in 3h 54m" / "Resets now" for a window's time-until-reset (ms). */
export function formatResetCountdown(ms: number): string {
  const duration = formatResetDuration(ms)
  return duration === 'now' ? 'Resets now' : `Resets in ${duration}`
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** Schedule just past the next floored minute/hour label boundary, not every second; choose the earliest delay across future resets. */
export function getResetCountdownNextTickDelay(
  now: number,
  resetTimes: readonly number[]
): number | null {
  let nextDelay: number | null = null
  for (const resetAt of resetTimes) {
    if (!Number.isFinite(resetAt) || resetAt <= now) {
      continue
    }
    const remainingMs = resetAt - now
    const tickUnitMs = remainingMs >= DAY_MS ? HOUR_MS : MINUTE_MS
    // Why: +1ms so the timeout fires just past the boundary the label flips on.
    const delayMs = (remainingMs % tickUnitMs) + 1
    nextDelay = nextDelay === null ? delayMs : Math.min(nextDelay, delayMs)
  }
  return nextDelay
}
