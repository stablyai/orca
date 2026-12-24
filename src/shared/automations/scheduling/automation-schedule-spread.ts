import type { Automation } from '../automation-definition'
import { nextAutomationOccurrenceAfter } from './automation-schedule-occurrences'

/** Hourly and daily schedules land on :00 on every desktop at once; each starts up to this much later. */
export const MAX_SCHEDULE_SPREAD_MS = 3 * 60 * 1000

/** Schedules closer together than this keep their exact minute; only the :00-style cadences pile up. */
const MIN_SPREAD_GAP_MS = 15 * 60 * 1000

/** How long after its time a scheduled run is still starting on time: its spread plus one 60 s tick. */
export const SCHEDULED_START_WINDOW_MS = MAX_SCHEDULE_SPREAD_MS + 60 * 1000

/**
 * How long after `occurrence` this automation's scheduled run starts, fixed by its id. `timezone`
 * is the zone its schedule is read in (undefined: this host's clock), as for its occurrences.
 */
export function automationScheduleSpreadMs(
  automation: Pick<Automation, 'id' | 'rrule' | 'dtstart' | 'skipScheduleSpread'>,
  occurrence: number,
  timezone: string | undefined
): number {
  if (automation.skipScheduleSpread) {
    return 0
  }
  let gapMs: number
  try {
    gapMs =
      nextAutomationOccurrenceAfter(automation.rrule, automation.dtstart, occurrence, timezone) -
      occurrence
  } catch {
    return 0
  }
  return gapMs >= MIN_SPREAD_GAP_MS
    ? Math.floor(idFraction(automation.id) * MAX_SCHEDULE_SPREAD_MS)
    : 0
}

/** A next run whose time passed within the start window is starting now, not overdue. */
export function shownNextRunAt(nextRunAt: number, now: number): number {
  return nextRunAt <= now && now - nextRunAt <= SCHEDULED_START_WINDOW_MS ? now : nextRunAt
}

/** FNV-1a of the id with a murmur3 finalizer, so ids differing in one character still spread; in [0, 1). */
export function idFraction(id: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16
  return (hash >>> 0) / 0x1_0000_0000
}
