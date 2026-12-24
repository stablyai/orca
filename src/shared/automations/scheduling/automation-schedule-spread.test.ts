import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../automation-event-triggers'
import type { AutomationRunMessage } from '../automation-run-message'
import {
  automationRunReason,
  sayAutomationRunEnglish,
  type AutomationRunWording
} from '../automation-run-row-words'
import {
  automationScheduleSpreadMs,
  MAX_SCHEDULE_SPREAD_MS,
  SCHEDULED_START_WINDOW_MS,
  shownNextRunAt
} from './automation-schedule-spread'

const HOUR_START = Date.UTC(2026, 11, 2, 15, 0, 0)
const DTSTART = Date.UTC(2026, 0, 1)

const spreadOf = (id: string, rrule = 'FREQ=HOURLY;BYMINUTE=0') =>
  automationScheduleSpreadMs({ id, rrule, dtstart: DTSTART }, HOUR_START, 'UTC')

describe('automationScheduleSpreadMs', () => {
  it('gives an automation the same offset at every occurrence', () => {
    const at = (occurrence: number) =>
      automationScheduleSpreadMs(
        { id: 'auto-a', rrule: 'FREQ=HOURLY;BYMINUTE=0', dtstart: DTSTART },
        occurrence,
        'UTC'
      )
    expect(at(HOUR_START + 3_600_000)).toBe(at(HOUR_START))
  })

  it.each([
    ['random ids', () => randomUUID()],
    ['sequential ids', (index: number) => `auto-${index}`]
  ])('spreads %s evenly across the window', (_label, makeId) => {
    const offsets = Array.from({ length: 3000 }, (_, index) => spreadOf(makeId(index)))
    expect(Math.max(...offsets)).toBeLessThan(MAX_SCHEDULE_SPREAD_MS)
    for (let slice = 0; slice < 6; slice += 1) {
      const inSlice = offsets.filter(
        (offset) => Math.floor(offset / (MAX_SCHEDULE_SPREAD_MS / 6)) === slice
      )
      expect(inSlice.length).toBeGreaterThan(400)
    }
  })

  it('keeps schedules under 15 minutes apart on their exact minute', () => {
    for (let index = 0; index < 50; index += 1) {
      expect(spreadOf(`auto-${index}`, '* * * * *')).toBe(0)
      expect(spreadOf(`auto-${index}`, '*/10 * * * *')).toBe(0)
    }
    expect(
      Array.from({ length: 50 }, (_, index) => spreadOf(`auto-${index}`, '*/15 * * * *')).some(
        (offset) => offset > 0
      )
    ).toBe(true)
  })

  it('reads the gap in the zone it is given', () => {
    // At 15:00 UTC, :00 and :10 are 10 minutes apart in UTC but 15 in Kathmandu (+5:45).
    const automation = { id: 'auto-a', rrule: '0,10 * * * *', dtstart: DTSTART }
    expect(automationScheduleSpreadMs(automation, HOUR_START, 'UTC')).toBe(0)
    expect(automationScheduleSpreadMs(automation, HOUR_START, 'Asia/Kathmandu')).toBeGreaterThan(0)
  })
})

describe('opting out of the spread', () => {
  it('returns zero when skipped, and the default spread when absent or false', () => {
    const skipped = { id: 'auto-a', rrule: 'FREQ=HOURLY;BYMINUTE=0', dtstart: DTSTART }
    for (let index = 0; index < 50; index += 1) {
      expect(
        automationScheduleSpreadMs(
          { ...skipped, id: `auto-${index}`, skipScheduleSpread: true },
          HOUR_START,
          'UTC'
        )
      ).toBe(0)
    }
    const spreads = Array.from({ length: 50 }, (_, index) =>
      automationScheduleSpreadMs({ ...skipped, id: `auto-${index}` }, HOUR_START, 'UTC')
    )
    expect(spreads.some((spread) => spread > 0)).toBe(true)
    expect(
      automationScheduleSpreadMs({ ...skipped, skipScheduleSpread: false }, HOUR_START, 'UTC')
    ).toBe(automationScheduleSpreadMs(skipped, HOUR_START, 'UTC'))
  })
})

describe('a run inside its start window', () => {
  it('shows its next run as now, never as past', () => {
    expect(shownNextRunAt(HOUR_START, HOUR_START + SCHEDULED_START_WINDOW_MS)).toBe(
      HOUR_START + SCHEDULED_START_WINDOW_MS
    )
    expect(shownNextRunAt(HOUR_START, HOUR_START + SCHEDULED_START_WINDOW_MS + 1)).toBe(HOUR_START)
    expect(shownNextRunAt(HOUR_START + 1, HOUR_START)).toBe(HOUR_START + 1)
  })

  it('is not worded as late', () => {
    const run: AutomationRunMessage = {
      runId: 'r1',
      automation: {
        id: 'a1',
        name: 'Digest',
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        ...EVENT_ONLY_SCHEDULE,
        workspaceId: null
      },
      trigger: 'scheduled',
      scheduledFor: HOUR_START,
      instructionsLength: 0
    }
    const wording: AutomationRunWording = {
      say: sayAutomationRunEnglish,
      formatTime: () => '3:00 PM',
      schedule: 'Hourly'
    }
    const reason = (ranAt: number) => automationRunReason(run, 'ran', ranAt, wording)
    expect(reason(HOUR_START + SCHEDULED_START_WINDOW_MS)).toBe('Hourly')
    expect(reason(HOUR_START + SCHEDULED_START_WINDOW_MS + 1)).not.toBe('Hourly')
  })
})
