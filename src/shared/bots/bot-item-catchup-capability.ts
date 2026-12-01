// Older hosts drop catchUp and since from bots.items.list and would return unfiltered rows.
export const BOTS_ITEM_CATCH_UP_RUNTIME_CAPABILITY = 'bots.item-list-catch-up.v1' as const
