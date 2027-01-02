// Older hosts drop expectedVersion from bots.items.set.
export const BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY = 'bots.item-set-version.v1' as const
// Older hosts drop keepUnanswered from bots.items.set, which would replace the questions it keeps.
export const BOTS_ITEM_KEEP_UNANSWERED_RUNTIME_CAPABILITY = 'bots.item-keep-unanswered.v1' as const
