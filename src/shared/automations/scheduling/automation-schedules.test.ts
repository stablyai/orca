import { describe, expect, it, vi } from 'vitest'
import {
  describeAutomationSchedule,
  formatAutomationSchedule,
  getAutomationScheduleMinuteInterval
} from './automation-schedules'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from './automation-schedule-occurrences'
import { canonicalAutomationSchedule } from './automation-schedule-canonical-form'
import {
  getAutomationScheduleInputError,
  isValidAutomationSchedule,
  parseCronExpression,
  withoutIgnoredRruleParts
} from './automation-schedule-parsing'

describe('automation schedules', () => {
  it.each([
    ['SAT-SUN', [6, 0]],
    ['sa-Su', [6, 0]],
    ['MON-SUN/2', [1, 3, 5, 0]],
    ['SUN-SUN', [0]]
  ])('expands weekday range %s', (range, days) => {
    const cron = parseCronExpression(`0 9 * * ${range}`, { strictInput: true })
    expect(cron.daysOfWeek).toEqual(new Set(days))
  })

  it.each(['6-0', 'FRI-MON'])('rejects descending weekday range %s', (range) => {
    expect(isValidAutomationSchedule(`0 9 * * ${range}`)).toBe(false)
  })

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

  // Desktop and mobile read the label and descriptor, so naming the interval must not change either (#86974).
  it.each([
    ['*/5 * * * *', 5, '*/5 * * * *', 'custom'],
    ['*/10 * * * *', 10, '*/10 * * * *', 'custom'],
    ['*/1 * * * *', 1, '*/1 * * * *', 'custom'],
    ['5,15,25,35,45,55 * * * *', 10, '5,15,25,35,45,55 * * * *', 'custom'],
    ['5/10 * * * *', 10, '5/10 * * * *', 'custom'],
    ['*/7 * * * *', null, '*/7 * * * *', 'custom'],
    ['*/5 9 * * *', null, '*/5 9 * * *', 'custom'],
    ['5 * * * *', null, 'Hourly at :05', 'hourly']
  ])('reads the minute interval of %s', (schedule, minutes, label, kind) => {
    expect(getAutomationScheduleMinuteInterval(schedule)).toBe(minutes)
    expect(formatAutomationSchedule(schedule)).toBe(label)
    expect(describeAutomationSchedule(schedule).kind).toBe(kind)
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
describe('RRULE parts the scheduler drops', () => {
  const everyOtherWednesday = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;BYHOUR=11;BYMINUTE=0'

  it.each([
    [everyOtherWednesday, 'INTERVAL=2'],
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
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0;',
    'FREQ=WEEKLY;INTERVAL=1;WKST=MO;BYDAY=MO;BYHOUR=9;BYMINUTE=0;BYSECOND=0'
  ])('accepts %s', (rule) => {
    expect(getAutomationScheduleInputError(rule)).toBeNull()
  })

  // A move re-creates the automation on another host, whose create check refuses dropped parts.
  it.each([
    [everyOtherWednesday, 'FREQ=WEEKLY;BYDAY=WE;BYHOUR=11;BYMINUTE=0'],
    ['FREQ=WEEKLY;BYDAY=MO,,FR;BYHOUR=9', 'FREQ=WEEKLY;BYDAY=MO,FR;BYHOUR=9;BYMINUTE=0'],
    ['FREQ=WEEKLY;BYDAY=MO;BYDAY=WE;BYHOUR=9;COUNT=3', 'FREQ=WEEKLY;BYDAY=WE;BYHOUR=9;BYMINUTE=0'],
    ['FREQ=DAILY;BYDAY=MO;BYHOUR=9=10;UNTIL=20270101T000000Z', 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0'],
    ['FREQ=HOURLY;BYHOUR=9;BYMINUTE=15;INTERVAL=3', 'FREQ=HOURLY;BYMINUTE=15'],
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
})
