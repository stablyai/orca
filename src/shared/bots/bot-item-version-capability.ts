// Older hosts drop expectedVersion or chat from bots.items.set.
export const BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY = 'bots.item-set-version.v1' as const
export const BOTS_ITEM_SET_CHAT_RUNTIME_CAPABILITY = 'bots.item-set-chat.v1' as const
export const BOTS_ITEM_SET_RUNTIME_CAPABILITIES = [
  BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY,
  BOTS_ITEM_SET_CHAT_RUNTIME_CAPABILITY
] as const
