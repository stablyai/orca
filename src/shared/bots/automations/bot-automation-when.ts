import { hasAutomationSchedule, type AutomationEventTrigger } from '../../automation-event-triggers'
import {
  describeAutomationSchedule,
  type AutomationScheduleDescriptor
} from '../../automations/scheduling/automation-schedules'
import type { Automation } from '../../automations/automation-definition'

/** What says when an automation runs. The facts that a chat keeps have no zone. */
export type BotAutomationTiming = Pick<Automation, 'dtstart' | 'rrule'> &
  Partial<Pick<Automation, 'timezone' | 'timezoneExplicit'>>

type BotAutomationWhenPart<T = AutomationEventTrigger> =
  | { kind: 'schedule'; schedule: AutomationScheduleDescriptor; namedZone?: string }
  | { kind: 'event'; trigger: T }

/** When an automation runs: its schedule, then each event that starts it. Each side words the parts. */
export function botAutomationWhenParts<T>(
  automation: BotAutomationTiming & { on?: readonly T[] }
): BotAutomationWhenPart<T>[] {
  return [
    ...(hasAutomationSchedule(automation)
      ? [
          {
            kind: 'schedule' as const,
            schedule: describeAutomationSchedule(automation.rrule),
            namedZone: automation.timezoneExplicit ? automation.timezone : undefined
          }
        ]
      : []),
    ...(automation.on ?? []).map((trigger) => ({ kind: 'event' as const, trigger }))
  ]
}
