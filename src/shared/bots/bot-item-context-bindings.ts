export const BOT_ITEM_CONTEXT_BINDING_ROLES = ['origin', 'execution', 'current'] as const
export type BotItemContextBindingRole = (typeof BOT_ITEM_CONTEXT_BINDING_ROLES)[number]

export const BOT_ITEM_CONTEXT_BINDING_STATES = ['active', 'detached', 'closed'] as const
export type BotItemContextBindingState = (typeof BOT_ITEM_CONTEXT_BINDING_STATES)[number]

export const BOT_ITEM_CONTEXT_TAB_KINDS = [
  'chat',
  'group_room',
  'worker',
  'terminal',
  'browser',
  'unknown'
] as const
export type BotItemContextTabKind = (typeof BOT_ITEM_CONTEXT_TAB_KINDS)[number]

export type BotItemContextBindingRecord = {
  id: number
  itemUid: string
  role: BotItemContextBindingRole
  groupId: string | null
  botId: string
  sessionId: string
  tabId: string | null
  tabKind: BotItemContextTabKind
  state: BotItemContextBindingState
  createdAt: number
  updatedAt: number
  detachedAt: number | null
  closedAt: number | null
}

export type BotItemContextBindingInput = {
  itemUid: string
  role: BotItemContextBindingRole
  groupId?: string | null
  botId: string
  sessionId: string
  tabId?: string | null
  tabKind?: BotItemContextTabKind
}

export type BotItemContextBindingFilter = {
  tabId?: string
  sessionId?: string
  groupId?: string
  itemUid?: string
}
