const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const MORNING_HOUR = 9

export type ThreadSnoozeChoiceId =
  | 'quarter-hour'
  | 'hour'
  | 'three-hours'
  | 'tomorrow'
  | 'next-week'

/** One constructor call: stepping a Date that sits in a DST gap can carry the skipped hour along. */
export const snoozeDateAt = (base: Date, daysAhead: number, hour: number, minute = 0): Date =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + daysAhead, hour, minute)

const daysToMonday = (now: Date): number => (8 - now.getDay()) % 7 || 7

/** Soonest first, on the device's own clock. `until` takes the time of the pick, so an hour counts from there. */
export function threadSnoozeChoices(
  opened: Date
): { id: ThreadSnoozeChoiceId; until: (now: Date) => number }[] {
  return [
    { id: 'quarter-hour', until: (now) => now.getTime() + 15 * MINUTE_MS },
    { id: 'hour', until: (now) => now.getTime() + HOUR_MS },
    { id: 'three-hours', until: (now) => now.getTime() + 3 * HOUR_MS },
    { id: 'tomorrow', until: (now) => snoozeDateAt(now, 1, MORNING_HOUR).getTime() },
    // On a Sunday, Monday is tomorrow.
    ...(daysToMonday(opened) > 1
      ? [
          {
            id: 'next-week' as const,
            until: (now: Date) => snoozeDateAt(now, daysToMonday(now), MORNING_HOUR).getTime()
          }
        ]
      : [])
  ]
}

export const localTime = (date: Date): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

/** The picked day at `time` ("09:00"); null unless that is a time ahead. */
export function customSnoozeUntil(day: Date, time: string, now: number): number | null {
  const [, hour, minute] = /^(\d{2}):(\d{2})$/.exec(time) ?? []
  if (!hour || !minute) {
    return null
  }
  const wake = snoozeDateAt(day, 0, Number(hour), Number(minute))
  // Date picks the first occurrence of a repeated time. The second may still be ahead.
  if (wake.getTime() <= now) {
    const repeated = snoozeDateAt(day, 1, 0).getTimezoneOffset() - wake.getTimezoneOffset()
    if (repeated > 0) {
      wake.setTime(wake.getTime() + repeated * MINUTE_MS)
    }
  }
  // A time skipped by a DST change does not exist.
  return wake.getTime() > now &&
    wake.toDateString() === day.toDateString() &&
    localTime(wake) === time
    ? wake.getTime()
    : null
}
