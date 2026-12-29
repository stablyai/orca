const DAY_MS = 24 * 60 * 60 * 1000

/** Whether a word such as "yesterday" or "last month" is true on the local calendar: 30 hours ago can be two dates back. */
export function relativeWordFitsCalendar(
  at: number,
  now: number,
  value: number,
  unit: Intl.RelativeTimeFormatUnit
): boolean {
  const then = new Date(at)
  const today = new Date(now)
  const years = then.getFullYear() - today.getFullYear()
  if (unit === 'year') {
    return value === years
  }
  if (unit === 'month') {
    return value === years * 12 + then.getMonth() - today.getMonth()
  }
  return unit !== 'day' || value === calendarDay(then) - calendarDay(today)
}

// Counted in UTC, where every day has 24 hours.
function calendarDay(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS
}
