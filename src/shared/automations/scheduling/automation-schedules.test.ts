import { describe, expect, it, vi } from 'vitest'
import { describeAutomationSchedule, formatAutomationSchedule } from './automation-schedules'
import {
  latestAutomationOccurrenceAtOrBefore,
  needsScheduleRulesCapability,
  nextAutomationOccurrenceAfter
} from './automation-schedule-occurrences'
import { canonicalAutomationSchedule } from './automation-schedule-canonical-form'
import {
  getAutomationScheduleInputError,
  isRunnableAutomationSchedule,
  isValidAutomationSchedule,
  tryParseAutomationRrule,
  withoutIgnoredRruleParts
} from './automation-schedule-parsing'

describe('automation schedules', () => {
  it('accepts mixed-case RRULE keywords and runs on the requested weekday', () => {
    const schedule = 'freq=WeEkLy;byday=mo,Fr;BYHOUR=9;BYMINUTE=15;wkst=su'
    const start = Date.parse('2026-12-02T00:00:00Z')
    expect(getAutomationScheduleInputError(schedule)).toBeNull()
    expect(nextAutomationOccurrenceAfter(schedule, start, start, 'UTC')).toBe(
      Date.parse('2026-12-04T09:15:00Z')
    )
    expect(canonicalAutomationSchedule(schedule)).toBe(
      'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=15;WKST=SU'
    )
    expect(canonicalAutomationSchedule('0 9 * * mon')).toBe('0 9 * * mon')
    // Only ASCII folds: older parsers refuse look-alikes such as dotless ı.
    expect(getAutomationScheduleInputError('FREQ=DAıLY;BYHOUR=9;BYMINUTE=0')).not.toBeNull()
  })

  // Follow the local-time occurrence tests: Windows Node may ignore runtime TZ changes.
  it.skipIf(process.platform === 'win32')('keeps the configured time on spring-forward day', () => {
    const timeZone = 'America/New_York'
    try {
      vi.stubEnv('TZ', timeZone)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-03-08T12:00:00-04:00'))
      expect(new Date(2026, 2, 8, 2, 30).getHours()).toBe(3)
      // Format the expected wall time independently of the runner's locale.
      const expectedTime = new Intl.DateTimeFormat(undefined, {
        hour: 'numeric',
        minute: '2-digit',
        timeZone
      }).format(new Date('2026-03-09T02:30:00-04:00'))

      expect(formatAutomationSchedule('30 2 * * *')).toBe(`Daily at ${expectedTime}`)
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })

  it.each([
    ['\u001b[2J', '\\x1b[2J'],
    ['\u001b]52;c;ZXZpbA==\u0007', '\\x1b]52;c;ZXZpbA==\\x07'],
    ['\u009b2J', '\\x9b2J'],
    ['\t\r\n', '\\x09\\x0d\\x0a']
  ])('renders accepted control bytes as printable schedule text', (control, escaped) => {
    const prefix = 'FREQ=WEEKLY;BYDAY=TU,TH;BYHOUR=8;BYMINUTE=0;X='
    const expression = `${prefix}${control};Y=keep`
    const expected = `${prefix}${escaped};Y=keep`

    expect(isRunnableAutomationSchedule(expression)).toBe(true)
    expect(formatAutomationSchedule(expression)).toBe(expected)
    expect(describeAutomationSchedule(expression)).toEqual({ kind: 'custom', expression: expected })
  })

  it('computes custom cron schedules', () => {
    const next = nextAutomationOccurrenceAfter(
      '15 10 * * 1-5',
      new Date('2026-05-01T00:00:00').getTime(),
      new Date('2026-05-15T12:00:00').getTime()
    )
    expect(next).toBe(new Date('2026-05-18T10:15:00').getTime())

    const latest = latestAutomationOccurrenceAtOrBefore(
      '15 10 * * 1-5',
      new Date('2026-05-01T00:00:00').getTime(),
      new Date('2026-05-15T12:00:00').getTime()
    )
    expect(latest).toBe(new Date('2026-05-15T10:15:00').getTime())
  })

  // Star-step */1 stays unrestricted, preserving AND and Monday-only firing (#15896).
  it('treats a stepped cron day-of-month field as unrestricted for DOM/DOW matching', () => {
    const next = nextAutomationOccurrenceAfter(
      '0 9 */1 * MON',
      new Date('2026-05-01T00:00:00').getTime(),
      new Date('2026-05-15T12:00:00').getTime()
    )
    expect(next).toBe(new Date('2026-05-18T09:00:00').getTime())
    expect(isValidAutomationSchedule('0 9 * * 0-7')).toBe(true)
    expect(isValidAutomationSchedule('0 9 * * 1-7')).toBe(true)
  })

  it('finds rare but valid leap-day custom cron schedules', () => {
    const next = nextAutomationOccurrenceAfter(
      '0 0 29 2 *',
      new Date('2026-05-01T00:00:00').getTime(),
      new Date('2026-05-15T12:00:00').getTime()
    )
    expect(next).toBe(new Date('2028-02-29T00:00:00').getTime())
  })
})

// New input refuses RRULE parts the scheduler would drop; stored rules keep running with their cadence label (#45519).
// INTERVAL runs every Nth period, so it is no longer dropped.
describe('RRULE parts the scheduler drops', () => {
  const everyOtherWednesday = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;BYHOUR=11;BYMINUTE=0'

  it.each([
    ['FREQ=DAILY;INTERVAL=53', 'INTERVAL=53'],
    ['FREQ=DAILY;INTERVAL=2.5', 'INTERVAL=2.5'],
    ['FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=WE', 'WKST=SU'],
    ['FREQ=DAILY;BYDAY=MO;BYHOUR=9;BYMINUTE=0', 'BYDAY=MO'],
    ['FREQ=HOURLY;BYHOUR=9;BYMINUTE=0', 'BYHOUR=9'],
    ['FREQ=WEEKLY;BYDAY=MO;BYDAY=WE;BYHOUR=9', 'BYDAY=MO'],
    ['FREQ=WEEKLY;BYDAY=MO,,FR;BYHOUR=9', 'BYDAY=MO,,FR'],
    ['FREQ=DAILY;BYMINUTE=', 'BYMINUTE='],
    ['FREQ=DAILY;BYHOUR=9=10', 'BYHOUR=9=10']
  ])('refuses %s as new input, naming %s', (rule, part) => {
    expect(isValidAutomationSchedule(rule)).toBe(false)
    expect(getAutomationScheduleInputError(rule)).toContain(`"${part}"`)
  })

  it.each([
    everyOtherWednesday,
    'FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=WE',
    'FREQ=DAILY;INTERVAL=3;WKST=SU',
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0;',
    'FREQ=WEEKLY;INTERVAL=1;WKST=MO;BYDAY=MO;BYHOUR=9;BYMINUTE=0;BYSECOND=0'
  ])('accepts %s', (rule) => {
    expect(getAutomationScheduleInputError(rule)).toBeNull()
  })

  // A move re-creates the automation on another host, whose create check refuses dropped parts.
  it.each([
    [`${everyOtherWednesday};COUNT=3`, everyOtherWednesday],
    ['FREQ=WEEKLY;BYDAY=MO,,FR;BYHOUR=9', 'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0'],
    ['FREQ=WEEKLY;BYDAY=MO;BYDAY=WE;BYHOUR=9;COUNT=3', 'FREQ=WEEKLY;BYDAY=WE;BYHOUR=9;BYMINUTE=0'],
    ['FREQ=DAILY;BYDAY=MO;BYHOUR=9=10;UNTIL=20270101T000000Z', 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'],
    ['FREQ=HOURLY;BYHOUR=9;BYMINUTE=15;INTERVAL=3', 'FREQ=HOURLY;INTERVAL=3;BYMINUTE=15'],
    [
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYHOUR=9;WKST=SU',
      'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0'
    ],
    ['FREQ=DAILY;BYHOUR=0x10;BYMINUTE=1e1', 'FREQ=DAILY;BYHOUR=16;BYMINUTE=10']
  ])('rebuilds stored %s for a move with the same runs', (stored, rebuilt) => {
    expect(withoutIgnoredRruleParts(stored)).toBe(rebuilt)
    expect(getAutomationScheduleInputError(rebuilt)).toBeNull()
    const dtstart = new Date('2026-05-15T00:00:00').getTime()
    let storedRun = dtstart
    let rebuiltRun = dtstart
    for (let i = 0; i < 5; i += 1) {
      storedRun = nextAutomationOccurrenceAfter(stored, dtstart, storedRun)
      rebuiltRun = nextAutomationOccurrenceAfter(rebuilt, dtstart, rebuiltRun)
      expect(rebuiltRun).toBe(storedRun)
    }
  })

  it.each([
    'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;BYHOUR=9;BYMINUTE=0',
    everyOtherWednesday,
    '0 9 * * 1-5',
    'not a rule'
  ])('keeps %s for a move when nothing is dropped', (stored) => {
    expect(withoutIgnoredRruleParts(stored)).toBe(stored)
  })

  it('gives an interval rule no preset, and only it needs the host capability', () => {
    expect(tryParseAutomationRrule(everyOtherWednesday)).toBeNull()
    expect(describeAutomationSchedule(everyOtherWednesday)).toEqual({
      kind: 'custom',
      expression: everyOtherWednesday
    })
    expect(needsScheduleRulesCapability(everyOtherWednesday)).toBe(true)
    expect(needsScheduleRulesCapability('FREQ=WEEKLY;INTERVAL=1;BYDAY=WE')).toBe(false)
    expect(needsScheduleRulesCapability('0 9 * * 1')).toBe(false)
  })
})

describe('schedule refusal text', () => {
  const accepted =
    'Use hourly, a 5-field cron expression such as "*/10 * * * *" (every 10 minutes), or an RRULE of FREQ=HOURLY with BYMINUTE, FREQ=DAILY with BYHOUR and BYMINUTE, or FREQ=WEEKLY with BYDAY, BYHOUR and BYMINUTE, each with an optional INTERVAL of 1 to 52.'
  const hints = { extraForms: 'hourly', oneTimeRun: 'For a single run, use --once.' }
  const limits = 'Schedules repeat until removed, so DTSTART, UNTIL and COUNT are not supported.'

  it.each([
    ['not a rule', `Bad. ${accepted}`],
    ['RRULE:FREQ=DAILY', `Bad. Drop the "RRULE:" prefix. ${accepted}`],
    [
      'DTSTART:20261121T090000Z\nRRULE:FREQ=DAILY',
      `Bad. Drop the "RRULE:" prefix. ${limits} For a single run, use --once. ${accepted}`
    ],
    [
      'FREQ=DAILY;COUNT=1',
      `Bad. RRULE part "COUNT=1" is not supported. ${limits} For a single run, use --once. ${accepted}`
    ],
    ['FREQ=DAILY;INTERVAL=0', `Bad. RRULE part "INTERVAL=0" is not supported. ${accepted}`],
    [
      'FREQ=DAILY;BYHOUR=0x10;BYMINUTE=0',
      `Bad. RRULE part "BYHOUR=0X10" is not supported. ${accepted}`
    ]
  ])('refuses %j naming what is accepted', (schedule, message) => {
    expect(getAutomationScheduleInputError(schedule, 'Bad.', hints)).toBe(message)
  })

  it.each([
    'BYHOUR=1e1;BYMINUTE=0',
    'BYHOUR=+9;BYMINUTE=0',
    'BYHOUR=9;BYMINUTE=5.0',
    'BYMINUTE=0b11'
  ])('refuses the time %s written in JavaScript notation', (time) => {
    expect(isValidAutomationSchedule(`FREQ=DAILY;${time}`)).toBe(false)
    expect(isRunnableAutomationSchedule(`FREQ=DAILY;${time}`)).toBe(true)
  })

  it('accepts a zero-padded RRULE time', () => {
    expect(getAutomationScheduleInputError('FREQ=DAILY;BYHOUR=09;BYMINUTE=05')).toBeNull()
  })

  it('accepts the cron interval example it gives', () => {
    expect(getAutomationScheduleInputError('*/10 * * * *')).toBeNull()
  })
})
