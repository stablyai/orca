import { BOTS_ITEM_PRIORITY_RUNTIME_CAPABILITY } from './bot-items'

// Older hosts drop expectedVersion from bots.items.set.
export const BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY = 'bots.item-set-version.v1' as const

export const BOTS_ITEM_RUNTIME_CAPABILITIES = [
  BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY,
  BOTS_ITEM_PRIORITY_RUNTIME_CAPABILITY
] as const
