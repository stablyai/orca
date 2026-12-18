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
import {
  automationScheduleCalendar,
  type ScheduleCalendar,
  type ScheduleWallTime
} from './automation-schedule-calendar'

const MINUTE_MS = 60 * 1000
const MINUTES_PER_DAY = 24 * 60
const DAY_MS = MINUTES_PER_DAY * MINUTE_MS
// Why: valid cron expressions like Feb 29 can have an 8-year gap across non-leap centuries.
const CRON_SCAN_DAYS = 9 * 366
const CRON_SCAN_MINUTES = CRON_SCAN_DAYS * MINUTES_PER_DAY
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const

// Wall-clock index per FREQ; epoch day 0 (1970-01-01) is a Thursday, so +3 starts weeks on Monday.
function intervalIndex(freq: ParsedRrule['freq'], f: ScheduleWallTime): number {
  const day = Date.UTC(f.year, f.month - 1, f.day) / DAY_MS
  return freq === 'HOURLY' ? day * 24 + f.hour : freq === 'WEEKLY' ? Math.floor((day + 3) / 7) : day
}

function onInterval(rule: ParsedRrule, start: ScheduleWallTime, fields: ScheduleWallTime): boolean {
  const steps = intervalIndex(rule.freq, fields) - intervalIndex(rule.freq, start)
  return ((steps % rule.interval) + rule.interval) % rule.interval === 0
}

function dayMatches(
  rule: ParsedRrule,
  calendar: ScheduleCalendar,
  start: ScheduleWallTime,
  timestamp: number
): boolean {
  const fields = calendar.fields(timestamp)
  if (!onInterval(rule, start, fields)) {
    return false
  }
  return rule.freq === 'DAILY' || rule.byDay.includes(DAY_CODES[fields.weekday])
}

/** The nearest time after `anchor` (direction 1) or at or before it (-1) that `timesOn` names. */
function scanDayCandidates(
  calendar: ScheduleCalendar,
  anchor: number,
  direction: 1 | -1,
  days: number,
  timesOn: (day: number) => number[]
): number | null {
  let day = calendar.startOfDay(anchor)
  for (let i = 0; i < days; i += 1) {
    let nearest: number | null = null
    for (const candidate of timesOn(day)) {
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

function rruleTimesOn(
  rule: ParsedRrule,
  calendar: ScheduleCalendar,
  start: ScheduleWallTime,
  day: number
): number[] {
  const candidate = calendar.atTime(day, rule.byHour, rule.byMinute)
  return dayMatches(rule, calendar, start, candidate) ? [candidate] : []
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

function timesOnDay(
  rule: ParsedSchedule,
  calendar: ScheduleCalendar,
  start: ScheduleWallTime
): (day: number) => number[] {
  return rule.kind === 'cron'
    ? (day) => fixedCronTimesOn(rule, calendar, day)
    : (day) => rruleTimesOn(rule, calendar, start, day)
}

function hourlyMatches(
  rule: ParsedRrule,
  calendar: ScheduleCalendar,
  start: ScheduleWallTime,
  timestamp: number
): boolean {
  const fields = calendar.fields(timestamp)
  if (fields.minute !== rule.byMinute) {
    return false
  }
  if (rule.interval === 1) {
    return true
  }
  // Why: every N wall hours means one run per wall slot; atTime picks a repeated slot's first pass,
  // which catches a fall-back of any length.
  if (calendar.atTime(calendar.startOfDay(timestamp), fields.hour, fields.minute) !== timestamp) {
    return false
  }
  return onInterval(rule, start, fields)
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
  start: ScheduleWallTime,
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
        : hourlyMatches(rule, calendar, start, candidate)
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
  const start = calendar.fields(dtstart)
  if (scansMinutes(rule)) {
    let first = floorToMinute(Math.max(dtstart, after))
    if (first <= after || first < dtstart) {
      first += MINUTE_MS
    }
    const candidate = scanMinutes(rule, calendar, start, dtstart, first, 1)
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
    timesOnDay(rule, calendar, start)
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
  const start = calendar.fields(dtstart)
  if (scansMinutes(rule)) {
    return scanMinutes(rule, calendar, start, dtstart, floorToMinute(now), -1)
  }
  // Back to dtstart and no further; the two spare days cover partial ends and short DST days.
  const days = Math.min(CRON_SCAN_DAYS, Math.ceil((now - dtstart) / DAY_MS) + 2)
  const candidate = scanDayCandidates(calendar, now, -1, days, timesOnDay(rule, calendar, start))
  return candidate !== null && candidate >= dtstart ? candidate : null
}

/** True when only a scheduler that reads INTERVAL runs this schedule as written. */
export function needsScheduleRulesCapability(schedule: string): boolean {
  try {
    const parsed = parseSchedule(schedule)
    return parsed.kind === 'rrule' && parsed.interval > 1
  } catch {
    return false
  }
}
