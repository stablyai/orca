// What a move to another bot must not keep. A wait answers in the chat that made it. A webhook, or a
// place or person looked up for the bot it runs as now, would be saved and never fire.
import {
  isConnectorTrigger,
  isWebhookTrigger,
  type AutomationEventTrigger
} from '../automation-event-triggers'
import type { AutomationOnce } from '../automation-once'
import type { Automation } from './automation-definition'

export type BotSwitchCarryRefusals = {
  wait: string | null
  places: string | null
  webhook: string | null
}

/** The retained wait, places and webhook a switch must not keep, each null when that one can move. */
export function botSwitchCarryRefusals(
  stored: Pick<Automation, 'on' | 'once'>,
  to: { name: string },
  next: { on?: readonly AutomationEventTrigger[]; once?: AutomationOnce }
): BotSwitchCarryRefusals {
  const rules = next.on ?? stored.on ?? []
  const retainedPlaces =
    next.on === undefined &&
    rules.some(
      (rule) =>
        isConnectorTrigger(rule) &&
        Boolean(
          rule.in?.length ||
          rule.project?.length ||
          rule.subject ||
          rule.from?.length ||
          rule.exceptFrom?.length
        )
    )
  return {
    wait:
      stored.once || next.once
        ? `A wait answers in the chat that made it, so it stays with its bot; make a new wait with --bot ${to.name}.`
        : null,
    places: retainedPlaces
      ? `Its events name places or people looked up for the bot it runs as now; give its events again with --on for ${to.name}.`
      : null,
    webhook: rules.some(isWebhookTrigger)
      ? `Its webhook belongs to the bot it runs as now; make a new automation with --bot ${to.name} for a webhook.`
      : null
  }
}
