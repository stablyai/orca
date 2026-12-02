import type { Automation } from '../automation-definition'
import { nextAutomationOccurrenceAfter } from './automation-schedule-occurrences'

/** Hourly and daily schedules land on :00 on every desktop at once; each starts up to this much later. */
export const MAX_SCHEDULE_SPREAD_MS = 3 * 60 * 1000

type SpreadAutomation = Pick<Automation, 'id' | 'rrule' | 'dtstart' | 'timezone'>

/**
 * How long after `occurrence` this automation's scheduled run starts: fixed by its id, and at most
 * a quarter of the gap to its next occurrence so a frequent cron still runs every time.
 */
export function automationScheduleSpreadMs(
  automation: SpreadAutomation,
  occurrence: number
): number {
  let gapMs: number
  try {
    gapMs =
      nextAutomationOccurrenceAfter(
        automation.rrule,
        automation.dtstart,
        occurrence,
        automation.timezone
      ) - occurrence
  } catch {
    return 0
  }
  const windowMs = Math.min(MAX_SCHEDULE_SPREAD_MS, Math.floor(gapMs / 4))
  return windowMs > 0 ? Math.floor(idFraction(automation.id) * windowMs) : 0
}

/** True once the stored next run and this automation's spread after it have both passed. */
export function scheduledRunIsDue(
  automation: SpreadAutomation & Pick<Automation, 'nextRunAt'>,
  now: number
): boolean {
  return (
    automation.nextRunAt <= now &&
    automation.nextRunAt + automationScheduleSpreadMs(automation, automation.nextRunAt) <= now
  )
}

/** FNV-1a of the id, as a fraction in [0, 1). */
function idFraction(id: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) / 0x1_0000_0000
}
