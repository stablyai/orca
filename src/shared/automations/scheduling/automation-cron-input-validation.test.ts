import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  latestAutomationOccurrenceAtOrBefore,
  nextAutomationOccurrenceAfter
} from './automation-schedule-occurrences'
import {
  isRunnableAutomationSchedule,
  isValidAutomationCronSchedule,
  isValidAutomationSchedule,
  parseCronExpression
} from './automation-schedule-parsing'

const ascending = (values: Set<number>): number[] => [...values].sort((left, right) => left - right)
const DTSTART = Date.parse('2027-01-01T00:00:00Z')

function runsBetween(
  schedule: string,
  from: string,
  to: string,
  timezone?: string,
  dtstart = DTSTART
): string[] {
  const runs: string[] = []
  let after = Date.parse(from)
  for (;;) {
    after = nextAutomationOccurrenceAfter(schedule, dtstart, after, timezone)
    if (after > Date.parse(to)) {
      return runs
    }
    runs.push(new Date(after).toISOString())
  }
}

describe('cron oversized steps (#15895)', () => {
  // Input-only validation preserves legacy cadence without mid-tick errors, keeping stored schedules editable.
  it('still runs a persisted oversized step, degenerating it to its single value', () => {
    expect(isRunnableAutomationSchedule('*/90 * * * *')).toBe(true)
    expect(ascending(parseCronExpression('*/90 * * * *').minutes)).toEqual([0])
    expect(
      nextAutomationOccurrenceAfter(
        '*/90 * * * *',
        new Date(2026, 4, 1, 0, 0).getTime(),
        new Date(2026, 4, 15, 9, 5).getTime()
      )
    ).toBe(new Date(2026, 4, 15, 10, 0).getTime())
  })
})

describe('cron numbers in JavaScript notation (#49684)', () => {
  it.each(['0x10 * * * *', '1e1 * * * *', '*/0b10 * * * *', '+5 * * * *', '5.0 * * * *'])(
    'refuses %s as new input',
    (schedule) => {
      expect(isValidAutomationCronSchedule(schedule)).toBe(false)
      expect(isValidAutomationSchedule(schedule)).toBe(false)
    }
  )

  it('accepts decimal and named cron numbers as new input', () => {
    expect(isValidAutomationCronSchedule('05 9 1-15/2 JAN-mar MON-fri')).toBe(true)
  })

  it('still runs a persisted hexadecimal minute at its old value', () => {
    expect(isRunnableAutomationSchedule('0x10 * * * *')).toBe(true)
    expect(ascending(parseCronExpression('0x10 * * * *').minutes)).toEqual([16])
  })
})

// Windows Node uses OS timezone and ignores runtime TZ changes, so skip this stub/precondition there.
describe.skipIf(process.platform === 'win32')('cron occurrence local-time controls', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('fires a fixed time local spring-forward skips once, the gap length later', () => {
    vi.stubEnv('TZ', 'America/New_York')
    // Precondition: the stub took and 2027-03-14 really does lose an hour here.
    expect(new Date(2027, 2, 14, 12).getTimezoneOffset()).toBe(
      new Date(2027, 2, 14, 0).getTimezoneOffset() - 60
    )

    expect(
      runsBetween('30 2 * * *', '2027-03-13T12:00:00-05:00', '2027-03-15T12:00:00-04:00')
    ).toEqual(['2027-03-14T07:30:00.000Z', '2027-03-15T06:30:00.000Z'])
  })

  it('fires a fixed time local fall-back repeats once, on its first pass', () => {
    vi.stubEnv('TZ', 'America/New_York')
    expect(new Date(2027, 10, 7, 12).getTimezoneOffset()).toBe(
      new Date(2027, 10, 7, 0).getTimezoneOffset() + 60
    )

    expect(
      runsBetween('30 1 * * *', '2027-11-06T12:00:00-04:00', '2027-11-08T12:00:00-05:00')
    ).toEqual(['2027-11-07T05:30:00.000Z', '2027-11-08T06:30:00.000Z'])
    const secondPass = Date.parse('2027-11-07T01:45:00-05:00')
    expect(latestAutomationOccurrenceAtOrBefore('30 1 * * *', DTSTART, secondPass)).toBe(
      Date.parse('2027-11-07T01:30:00-04:00')
    )
  })

  it('advances hourly schedules through both passes of the fall-back hour', () => {
    vi.stubEnv('TZ', 'America/New_York')
    const dtstart = new Date(2026, 0, 1).getTime()
    const firstPass = new Date('2026-11-01T01:30:00-04:00').getTime()
    const secondPass = new Date('2026-11-01T01:30:00-05:00').getTime()

    expect(nextAutomationOccurrenceAfter('FREQ=HOURLY;BYMINUTE=30', dtstart, firstPass)).toBe(
      secondPass
    )
    expect(nextAutomationOccurrenceAfter('FREQ=HOURLY;BYMINUTE=30', dtstart, secondPass)).toBe(
      secondPass + 60 * 60 * 1000
    )
    expect(
      latestAutomationOccurrenceAtOrBefore('FREQ=HOURLY;BYMINUTE=30', dtstart, secondPass + 5_000)
    ).toBe(secondPass)
    // An hour wildcard counts elapsed hours, so cron's hourly keeps both passes too.
    expect(nextAutomationOccurrenceAfter('30 * * * *', dtstart, firstPass)).toBe(secondPass)
  })
})

// The automation's own zone takes the Intl path, which runs on every platform.
describe('cron fixed times across DST in a named zone', () => {
  const zone = 'America/New_York'

  it('fires a skipped time once and a repeated time once, as the RRULE preset does', () => {
    const springForward = ['2027-03-13T12:00:00-05:00', '2027-03-15T12:00:00-04:00'] as const
    const fallBack = ['2027-11-06T12:00:00-04:00', '2027-11-08T12:00:00-05:00'] as const

    expect(runsBetween('30 2 * * *', ...springForward, zone)).toEqual([
      '2027-03-14T07:30:00.000Z',
      '2027-03-15T06:30:00.000Z'
    ])
    expect(runsBetween('FREQ=DAILY;BYHOUR=2;BYMINUTE=30', ...springForward, zone)).toEqual(
      runsBetween('30 2 * * *', ...springForward, zone)
    )
    expect(runsBetween('30 1 * * *', ...fallBack, zone)).toEqual([
      '2027-11-07T05:30:00.000Z',
      '2027-11-08T06:30:00.000Z'
    ])
    expect(runsBetween('FREQ=DAILY;BYHOUR=1;BYMINUTE=30', ...fallBack, zone)).toEqual(
      runsBetween('30 1 * * *', ...fallBack, zone)
    )
  })
})

describe('cron minute steps with a fixed hour across DST (#59253)', () => {
  const dtstart = Date.parse('2026-01-01T00:00:00Z')
  const newYork = 'America/New_York'
  const berlin = 'Europe/Berlin'
  const newYorkSpring = ['2026-03-07T12:00:00-05:00', '2026-03-09T12:00:00-04:00'] as const
  const newYorkFall = ['2026-10-31T12:00:00-04:00', '2026-11-02T12:00:00-05:00'] as const
  const berlinSpring = ['2026-03-28T12:00:00+01:00', '2026-03-30T12:00:00+02:00'] as const
  const berlinFall = ['2026-10-24T12:00:00+02:00', '2026-10-26T12:00:00+01:00'] as const

  const nySpringGapRuns = [
    '2026-03-08T07:00:00.000Z',
    '2026-03-08T07:30:00.000Z',
    '2026-03-09T06:00:00.000Z',
    '2026-03-09T06:30:00.000Z'
  ]
  const nyFallRuns = [
    '2026-11-01T05:00:00.000Z',
    '2026-11-01T05:30:00.000Z',
    '2026-11-02T06:00:00.000Z',
    '2026-11-02T06:30:00.000Z'
  ]

  it.each([
    ['*/30 2 * * *', newYork, newYorkSpring, nySpringGapRuns],
    ['0-59/30 2 * * *', newYork, newYorkSpring, nySpringGapRuns],
    ['0,30 2 * * *', newYork, newYorkSpring, nySpringGapRuns],
    [
      '30 2 * * *',
      newYork,
      newYorkSpring,
      ['2026-03-08T07:30:00.000Z', '2026-03-09T06:30:00.000Z']
    ],
    ['*/30 1 * * *', newYork, newYorkFall, nyFallRuns],
    ['0-59/30 1 * * *', newYork, newYorkFall, nyFallRuns],
    ['0,30 1 * * *', newYork, newYorkFall, nyFallRuns],
    ['30 1 * * *', newYork, newYorkFall, ['2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z']],
    [
      '*/30 2 * * *',
      berlin,
      berlinSpring,
      [
        '2026-03-29T01:00:00.000Z',
        '2026-03-29T01:30:00.000Z',
        '2026-03-30T00:00:00.000Z',
        '2026-03-30T00:30:00.000Z'
      ]
    ],
    [
      '*/30 2 * * *',
      berlin,
      berlinFall,
      [
        '2026-10-25T00:00:00.000Z',
        '2026-10-25T00:30:00.000Z',
        '2026-10-26T01:00:00.000Z',
        '2026-10-26T01:30:00.000Z'
      ]
    ]
  ])('%s in %s fires each wall time once, like the list form', (schedule, zone, window, runs) => {
    expect(runsBetween(schedule, window[0], window[1], zone, dtstart)).toEqual(runs)
  })

  it.each(['*/30 23 * * *', '0,30 23 * * *'])(
    '%s keeps both runs that the Nuuk gap moves past midnight',
    (schedule) => {
      expect(
        runsBetween(
          schedule,
          '2026-03-28T12:00:00Z',
          '2026-03-30T12:00:00Z',
          'America/Nuuk',
          dtstart
        )
      ).toEqual([
        '2026-03-29T01:00:00.000Z',
        '2026-03-29T01:30:00.000Z',
        '2026-03-30T00:00:00.000Z',
        '2026-03-30T00:30:00.000Z'
      ])
    }
  )

  it.each([
    ['FREQ=WEEKLY;BYDAY=SA;BYHOUR=23;BYMINUTE=30', '2026-03-29T01:30:00.000Z'],
    ['30 23 * * 6', '2026-03-29T01:30:00.000Z'],
    ['FREQ=WEEKLY;BYDAY=SU;BYHOUR=23;BYMINUTE=30', '2026-03-30T00:30:00.000Z'],
    ['30 23 * * 0', '2026-03-30T00:30:00.000Z']
  ])('%s runs for its own weekday when the Nuuk gap moves Saturday past midnight', (rule, run) => {
    const nuuk = 'America/Nuuk'
    expect(
      runsBetween(rule, '2026-03-29T01:00:00Z', '2026-03-31T00:00:00Z', nuuk, dtstart)
    ).toEqual([run])
    expect(
      latestAutomationOccurrenceAtOrBefore(rule, dtstart, Date.parse('2026-03-31T00:00:00Z'), nuuk)
    ).toBe(Date.parse(run))
  })

  it('keeps interval schedules on real elapsed time through the same transitions', () => {
    expect(
      runsBetween('*/15 * * * *', '2026-11-01T05:40:00Z', '2026-11-01T06:20:00Z', newYork, dtstart)
    ).toEqual(['2026-11-01T05:45:00.000Z', '2026-11-01T06:00:00.000Z', '2026-11-01T06:15:00.000Z'])
    expect(
      runsBetween(
        '*/15 0-6 * * *',
        '2026-11-01T05:40:00Z',
        '2026-11-01T06:20:00Z',
        newYork,
        dtstart
      )
    ).toEqual(['2026-11-01T05:45:00.000Z', '2026-11-01T06:00:00.000Z', '2026-11-01T06:15:00.000Z'])
    expect(
      runsBetween('0 */2 * * *', '2026-10-24T23:00:00Z', '2026-10-25T03:00:00Z', berlin, dtstart)
    ).toEqual(['2026-10-25T00:00:00.000Z', '2026-10-25T01:00:00.000Z', '2026-10-25T03:00:00.000Z'])
  })

  it.each([
    ['*/30 2 * * *', true],
    ['0-59/30 2 * * *', true],
    ['0,30 2 * * *', true],
    ['30 2 * * *', true],
    ['*/30 2,14 * * *', true],
    ['0,30 0-6 * * *', true],
    ['*/15 0-6 * * *', false],
    ['*/30 23,0 * * *', false],
    ['*/15 * * * *', false],
    ['0 */2 * * *', false],
    ['* 2 * * *', false],
    ['*/1 2 * * *', false]
  ])('classifies %s as fixed time: %s', (schedule, fixedTime) => {
    expect(parseCronExpression(schedule).fixedTime).toBe(fixedTime)
  })
})
