// The time a repeating automation ends, after which Orca starts no more runs and turns it off.
import type { Automation, AutomationUpdateInput } from './automation-definition'

/** Whether `at` is after the end; a run due exactly then still counts. */
export function pastAutomationEnd({ until }: Pick<Automation, 'until'>, at: number): boolean {
  return until !== undefined && at > until
}

/** What a person's switch sends: turned on after its end, an automation loses it, or Orca would turn
 *  it off again. The host keeps the end on any other update, such as a move between hosts. */
export function automationSwitched(
  automation: Pick<Automation, 'until'>,
  enabled: boolean
): Pick<AutomationUpdateInput, 'enabled' | 'until'> {
  const drop = enabled && pastAutomationEnd(automation, Date.now())
  return { enabled, ...(drop ? { until: null } : {}) }
}
