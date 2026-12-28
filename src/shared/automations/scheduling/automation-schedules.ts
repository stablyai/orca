import {
  parseSchedule,
  tryParseAutomationRrule,
  type ParsedCron
} from './automation-schedule-parsing'
import { cronHasPossibleOccurrence } from './automation-cron-occurrence'
import { escapeTerminalControlCharacters } from '../../terminal/output/terminal-control-character-escape'

export type AutomationCronScheduleClassification =
  | { kind: 'hourly'; minute: number; label: string }
  | { kind: 'daily'; hour: number; minute: number; label: string }
  | { kind: 'weekdays'; hour: number; minute: number; label: string }
  | { kind: 'weekly'; hour: number; minute: number; dayOfWeek: number; label: string }
  | { kind: 'custom'; expression: string; label: string }
  | { kind: 'invalid'; label: string }

/** Locale-free schedule shape: the renderer localizes it, the CLI renders it in English. */
export type AutomationScheduleDescriptor =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; hour: number; minute: number; dayOfWeek: number }
  // `expression` carries a scheduler-valid cron or RRULE no preset sentence can name (#24985).
  | { kind: 'custom'; expression: string }
  | { kind: 'invalid' }

// Why: shared labels feed the CLI, which must stay English regardless of OS or UI locale.
const EN_DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
] as const

/** Clock-time portion of a schedule label; numeric shape follows the OS region by convention. */
export function formatAutomationScheduleTime(hour: number, minute: number): string {
  return formatTime(hour, minute)
}

let timeFormat: Intl.DateTimeFormat | null = null

// Why: a UTC instant has no DST gap, so a time skipped today (2:30 on spring-forward day) keeps its saved label.
function formatTime(hour: number, minute: number): string {
  timeFormat ??= new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC'
  })
  return timeFormat.format(Date.UTC(2000, 0, 1, hour, minute))
}

function getSingleSetValue(values: Set<number>): number | null {
  if (values.size !== 1) {
    return null
  }
  return values.values().next().value as number
}

function setContainsExactly(values: Set<number>, expected: readonly number[]): boolean {
  if (values.size !== expected.length) {
    return false
  }
  return expected.every((value) => values.has(value))
}

function setContainsRange(values: Set<number>, min: number, max: number): boolean {
  if (values.size !== max - min + 1) {
    return false
  }
  for (let value = min; value <= max; value += 1) {
    if (!values.has(value)) {
      return false
    }
  }
  return true
}

function formatParsedRruleSchedule(
  schedule: NonNullable<ReturnType<typeof tryParseAutomationRrule>>
): string {
  if (schedule.preset === 'hourly') {
    return `Hourly at :${String(schedule.minute).padStart(2, '0')}`
  }
  const time = formatTime(schedule.hour, schedule.minute)
  if (schedule.preset === 'daily') {
    return `Daily at ${time}`
  }
  if (schedule.preset === 'weekdays') {
    return `Weekdays at ${time}`
  }
  return `${EN_DAY_NAMES[schedule.dayOfWeek]}s at ${time}`
}

function classifyParsedCronSchedule(
  rule: ParsedCron,
  source: string
): AutomationCronScheduleClassification {
  if (!cronHasPossibleOccurrence(rule, Date.now())) {
    return { kind: 'invalid', label: 'Invalid schedule' }
  }
  const minute = getSingleSetValue(rule.minutes)
  const hour = getSingleSetValue(rule.hours)
  const unrestrictedMonth = setContainsRange(rule.months, 1, 12)
  const everyDayOfMonth = setContainsRange(rule.daysOfMonth, 1, 31)
  const everyDayOfWeek = setContainsRange(rule.daysOfWeek, 0, 6)
  // Describe matched days, not lexical flags selecting AND/OR.
  const matchesEitherDayField = rule.dayOfMonthRestricted && rule.dayOfWeekRestricted
  const everyDay = matchesEitherDayField
    ? everyDayOfMonth || everyDayOfWeek
    : everyDayOfMonth && everyDayOfWeek
  const unrestrictedCalendar = everyDayOfMonth && unrestrictedMonth
  if (unrestrictedMonth && everyDay && setContainsRange(rule.hours, 0, 23)) {
    if (minute !== null) {
      return {
        kind: 'hourly',
        minute,
        label: `Hourly at :${String(minute).padStart(2, '0')}`
      }
    }
    // Include the gap to the next hour, which is shorter for steps like */7.
    const interval = 60 / rule.minutes.size
    if ([...rule.minutes].every((value) => rule.minutes.has((value + interval) % 60))) {
      return {
        kind: 'custom',
        expression: escapeTerminalControlCharacters(source, true),
        label: interval === 1 ? 'Every minute' : `Every ${interval} minutes`
      }
    }
  }
  if (minute !== null && hour !== null && unrestrictedMonth && everyDay) {
    return { kind: 'daily', hour, minute, label: `Daily at ${formatTime(hour, minute)}` }
  }
  // Weekday/weekly names only read true under AND; under OR the day-of-month half fires too.
  if (minute !== null && hour !== null && unrestrictedCalendar && !matchesEitherDayField) {
    const time = formatTime(hour, minute)
    if (setContainsExactly(rule.daysOfWeek, [1, 2, 3, 4, 5])) {
      return { kind: 'weekdays', hour, minute, label: `Weekdays at ${time}` }
    }
    const dayOfWeek = getSingleSetValue(rule.daysOfWeek)
    if (dayOfWeek !== null) {
      return {
        kind: 'weekly',
        hour,
        minute,
        dayOfWeek,
        label: `${EN_DAY_NAMES[dayOfWeek]}s at ${time}`
      }
    }
  }
  const expression = escapeTerminalControlCharacters(source, true)
  return { kind: 'custom', expression, label: expression }
}

export function formatAutomationSchedule(scheduleExpression: string): string {
  try {
    const trimmed = scheduleExpression.trim()
    const schedule = parseSchedule(trimmed)
    if (schedule.kind === 'cron') {
      return classifyParsedCronSchedule(schedule, trimmed).label
    }
    const rrule = tryParseAutomationRrule(trimmed)
    if (rrule === null) {
      return escapeTerminalControlCharacters(trimmed, true)
    }
    return formatParsedRruleSchedule(rrule)
  } catch {
    return 'Invalid schedule'
  }
}

function toScheduleDescriptor(
  classification: AutomationCronScheduleClassification
): AutomationScheduleDescriptor {
  const { label: _label, ...descriptor } = classification
  return descriptor
}

/** Share cron/RRULE parsing with formatAutomationSchedule, returning locale-free shape for caller-owned copy. */
export function describeAutomationSchedule(
  scheduleExpression: string
): AutomationScheduleDescriptor {
  try {
    const trimmed = scheduleExpression.trim()
    const schedule = parseSchedule(trimmed)
    if (schedule.kind === 'cron') {
      return toScheduleDescriptor(classifyParsedCronSchedule(schedule, trimmed))
    }
    const rrule = tryParseAutomationRrule(trimmed)
    if (rrule === null) {
      return { kind: 'custom', expression: escapeTerminalControlCharacters(trimmed, true) }
    }
    if (rrule.preset === 'hourly') {
      return { kind: 'hourly', minute: rrule.minute }
    }
    if (rrule.preset === 'weekly') {
      return {
        kind: 'weekly',
        hour: rrule.hour,
        minute: rrule.minute,
        dayOfWeek: rrule.dayOfWeek
      }
    }
    if (rrule.preset === 'weekdays') {
      return { kind: 'weekdays', hour: rrule.hour, minute: rrule.minute }
    }
    return { kind: 'daily', hour: rrule.hour, minute: rrule.minute }
  } catch {
    return { kind: 'invalid' }
  }
}
