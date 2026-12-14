import { automationScheduleCalendar } from './automation-schedule-calendar'

export function automationWallClockInputValue(timestamp: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).formatToParts(timestamp)
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${fields.year}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`
}

/** Reject invalid dates and skipped wall times. Repeated times use the scheduler's first instant. */
export function parseAutomationWallClockInput(value: string, timeZone: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    return null
  }
  const wall = Date.parse(`${value}:00Z`)
  if (!Number.isFinite(wall)) {
    return null
  }
  const instant = automationScheduleCalendar(timeZone).fromWallTime(wall)
  return automationWallClockInputValue(instant, timeZone) === value ? instant : null
}
