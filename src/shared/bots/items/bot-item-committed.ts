export type ItemThreadBinding = {
  workspaceId: string
  sessionId: string
  externalId: string
  createdAt: number
}
export type ItemReminderScope = { botId: string; threads: ReadonlyMap<string, ItemThreadBinding> }

export const BOT_ITEM_SIGNAL_STATUSES = ['needs_you', 'waiting', 'done'] as const

/** Only the persisted facts needed to identify a committed status record and its owning chat. */
export type BotItemCommitted = {
  itemId: string
  eventId: number
  botId: string
  chatId: string
  status: (typeof BOT_ITEM_SIGNAL_STATUSES)[number]
  occurredAt: number
  fromOwningChat?: true
  reminder?: { binding: ItemThreadBinding; askHash?: string }
}
