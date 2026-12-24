import type { AutomationSchedulePreset } from '../automation-definition'
import {
  parseSchedule,
  type ParsedCron,
  type ParsedRrule,
  type ParsedSchedule
} from './automation-schedule-parsing'
import {
  cronDateMatches,
  cronMatches,
  cronWallDateMatches,
  floorToMinute
} from './automation-cron-occurrence'
import { automationScheduleCalendar, type ScheduleCalendar } from './automation-schedule-calendar'

const MINUTE_MS = 60 * 1000
const MINUTES_PER_DAY = 24 * 60
const DAY_MS = MINUTES_PER_DAY * MINUTE_MS
// Why: valid cron expressions like Feb 29 can have an 8-year gap across non-leap centuries.
const CRON_SCAN_DAYS = 9 * 366
const CRON_SCAN_MINUTES = CRON_SCAN_DAYS * MINUTES_PER_DAY
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const

function dayMatches(rule: ParsedRrule, calendar: ScheduleCalendar, day: number): boolean {
  if (rule.freq === 'DAILY') {
    return true
  }
  const code = DAY_CODES[calendar.fields(day).weekday]
  return rule.byDay.includes(code)
}

/** The nearest time after `anchor` (direction 1) or at or before it (-1) that `timesOn` names. */
export function scanDayCandidates(
  calendar: ScheduleCalendar,
  anchor: number,
  direction: 1 | -1,
  days: number,
  timesOn: (day: number) => number[]
): number | null {
  let day = calendar.startOfDay(anchor)
  for (let i = 0; i < days; i += 1) {
    let nearest: number | null = null
    // Why: a spring-forward gap can move a late time past midnight, into the day of the anchor.
    const shifted = i === 0 && direction === 1 ? timesOn(calendar.addDays(day, -1)) : []
    for (const candidate of [...shifted, ...timesOn(day)]) {
      const inRange = direction === 1 ? candidate > anchor : candidate <= anchor
      if (inRange && (nearest === null || (candidate - nearest) * direction < 0)) {
        nearest = candidate
      }
    }
    if (nearest !== null) {
      return nearest
    }
    day = calendar.addDays(day, direction)
  }
  return null
}

function rruleTimesOn(rule: ParsedRrule, calendar: ScheduleCalendar, day: number): number[] {
  // Why: BYDAY names the scheduled day, not the one a spring-forward gap moves the time into.
  return dayMatches(rule, calendar, day) ? [calendar.atTime(day, rule.byHour, rule.byMinute)] : []
}

// Why: a fixed time resolves as an RRULE time does (RFC 5545): a fall-back repeat fires once, on
// its first pass, and a time spring-forward skips fires the gap's length later.
function fixedCronTimesOn(rule: ParsedCron, calendar: ScheduleCalendar, day: number): number[] {
  if (!cronDateMatches(rule, day, calendar)) {
    return []
  }
  const times: number[] = []
  for (const hour of rule.hours) {
    for (const minute of rule.minutes) {
      times.push(calendar.atTime(day, hour, minute))
    }
  }
  return times
}

function timesOnDay(rule: ParsedSchedule, calendar: ScheduleCalendar): (day: number) => number[] {
  return rule.kind === 'cron'
    ? (day) => fixedCronTimesOn(rule, calendar, day)
    : (day) => rruleTimesOn(rule, calendar, day)
}

function scansMinutes(rule: ParsedSchedule): boolean {
  return rule.kind === 'cron' ? !rule.fixedTime : rule.freq === 'HOURLY'
}

// Every wall date within a UTC day is that date or a neighbor, even across a midnight rollback.
function cronCouldMatchUtcDay(rule: ParsedCron, timestamp: number): boolean {
  const date = new Date(timestamp)
  // Date.UTC in the zoned calendar remaps years 0–99, including dates bordering year 100.
  if (date.getUTCFullYear() <= 100) {
    return true
  }
  for (let delta = -1; delta <= 1; delta++) {
    date.setTime(timestamp + delta * DAY_MS)
    if (
      cronWallDateMatches(rule, {
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        weekday: date.getUTCDay()
      })
    ) {
      return true
    }
  }
  return false
}

// Walk absolute minutes near possible dates so both passes of a repeated hour stay reachable.
function scanMinutes(
  rule: ParsedSchedule,
  calendar: ScheduleCalendar,
  dtstart: number,
  candidate: number,
  direction: 1 | -1
): number | null {
  const boundary = direction === 1 ? 0 : MINUTE_MS
  let remaining = CRON_SCAN_MINUTES
  while (remaining > 0 && candidate >= dtstart) {
    if (
      rule.kind === 'cron' &&
      (candidate + boundary) % DAY_MS === 0 &&
      !cronCouldMatchUtcDay(rule, candidate)
    ) {
      candidate += direction * DAY_MS
      remaining -= MINUTES_PER_DAY
      continue
    }
    const matches =
      rule.kind === 'cron'
        ? cronMatches(rule, candidate, calendar)
        : calendar.fields(candidate).minute === rule.byMinute
    if (matches) {
      return candidate
    }
    candidate += direction * MINUTE_MS
    remaining--
  }
  return null
}

export function buildAutomationRrule(args: {
  preset: Exclude<AutomationSchedulePreset, 'custom'>
  hour: number
  minute: number
  dayOfWeek?: number
}): string {
  const hour = Math.max(0, Math.min(23, Math.floor(args.hour)))
  const minute = Math.max(0, Math.min(59, Math.floor(args.minute)))
  if (args.preset === 'hourly') {
    return `FREQ=HOURLY;BYMINUTE=${minute}`
  }
  if (args.preset === 'weekdays') {
    return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=${hour};BYMINUTE=${minute}`
  }
  if (args.preset === 'weekly') {
    const day = DAY_CODES[Math.max(0, Math.min(6, Math.floor(args.dayOfWeek ?? 1)))]
    return `FREQ=WEEKLY;BYDAY=${day};BYHOUR=${hour};BYMINUTE=${minute}`
  }
  return `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}`
}

export function buildAutomationCronSchedule(args: {
  preset: Exclude<AutomationSchedulePreset, 'custom'>
  hour: number
  minute: number
  dayOfWeek?: number
}): string {
  const hour = Math.max(0, Math.min(23, Math.floor(args.hour)))
  const minute = Math.max(0, Math.min(59, Math.floor(args.minute)))
  if (args.preset === 'hourly') {
    return `${minute} * * * *`
  }
  if (args.preset === 'weekdays') {
    return `${minute} ${hour} * * 1-5`
  }
  if (args.preset === 'weekly') {
    const day = Math.max(0, Math.min(6, Math.floor(args.dayOfWeek ?? 1)))
    return `${minute} ${hour} * * ${day}`
  }
  return `${minute} ${hour} * * *`
}

/** `timezone` is the automation's; its hours and days are read on that wall clock. */
export function nextAutomationOccurrenceAfter(
  rrule: string,
  dtstart: number,
  after: number,
  timezone?: string
): number {
  const rule = parseSchedule(rrule)
  const calendar = automationScheduleCalendar(timezone)
  if (scansMinutes(rule)) {
    let first = floorToMinute(Math.max(dtstart, after))
    if (first <= after || first < dtstart) {
      first += MINUTE_MS
    }
    const candidate = scanMinutes(rule, calendar, dtstart, first, 1)
    if (candidate === null) {
      throw new Error('Unable to compute next automation run.')
    }
    return candidate
  }
  const candidate = scanDayCandidates(
    calendar,
    Math.max(dtstart - 1, after),
    1,
    CRON_SCAN_DAYS,
    timesOnDay(rule, calendar)
  )
  if (candidate === null) {
    throw new Error('Unable to compute next automation run.')
  }
  return candidate
}

export function latestAutomationOccurrenceAtOrBefore(
  rrule: string,
  dtstart: number,
  now: number,
  timezone?: string
): number | null {
  if (now < dtstart) {
    return null
  }
  const rule = parseSchedule(rrule)
  const calendar = automationScheduleCalendar(timezone)
  if (scansMinutes(rule)) {
    return scanMinutes(rule, calendar, dtstart, floorToMinute(now), -1)
  }
  // Back to dtstart and no further; the two spare days cover partial ends and short DST days.
  const days = Math.min(CRON_SCAN_DAYS, Math.ceil((now - dtstart) / DAY_MS) + 2)
  const candidate = scanDayCandidates(calendar, now, -1, days, timesOnDay(rule, calendar))
  return candidate !== null && candidate >= dtstart ? candidate : null
}
