import { hasAutomationSchedule } from '../../automation-event-triggers'
import type { Automation } from '../automation-definition'

export function supportsAutomationTimedPause(
  automation: Pick<Automation, 'once' | 'on' | 'dtstart'>
): boolean {
  return !automation.once && !automation.on?.length && hasAutomationSchedule(automation)
}

export function activeAutomationPauseUntil(
  automation: Pick<Automation, 'enabled' | 'pauseUntil'>,
  now: number
): number | undefined {
  const { enabled, pauseUntil } = automation
  return enabled && pauseUntil !== undefined && pauseUntil > now ? pauseUntil : undefined
}

/** Occurrence lookup is exclusive, so a slot at the deadline can still run. */
export function automationOccurrenceSearchStart(after: number, pauseUntil?: number): number {
  return pauseUntil === undefined ? after : Math.max(after, pauseUntil - 1)
}
