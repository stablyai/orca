// Bot item rules: matched on this host when a bot writes one of its items, so they are never sent to
// Orca Cloud and an older cloud never sees them.

export const ITEM_EVENT_KINDS = ['needs_you'] as const

/** Sent by a client that reads item rules; an older one gets each automation without them. */
export const ITEM_TRIGGERS_RUNTIME_CAPABILITY = 'automations.item-triggers.v1' as const

const MAX_FILTER_LENGTH = 200
const MAX_BOTS = 20

/** An item rule, checked on this host only. */
export type AutomationItemTrigger = {
  id: string
  source: 'item'
  event: (typeof ITEM_EVENT_KINDS)[number]
  /** Only items of these bots, by id or name in any case; absent means any bot on this host. */
  bots?: string[]
}

export function isItemTrigger<Rule extends { source: string }>(
  trigger: Rule
): trigger is Extract<Rule, { source: 'item' }> {
  return trigger.source === 'item'
}

export function assertItemTrigger(trigger: AutomationItemTrigger): void {
  if (
    (trigger.bots?.length ?? 0) > MAX_BOTS ||
    trigger.bots?.some((bot) => !bot.trim() || bot.length > MAX_FILTER_LENGTH)
  ) {
    throw new Error(`The item.${trigger.event} trigger's bot= is too long.`)
  }
}
