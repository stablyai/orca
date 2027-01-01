// The cross-bot board's columns: the Items groups, with Snoozed, Stale and Canceled items folded under
// the column of the status they have, so no item drops off the board.
import type { BotItemGroups } from '../bot-item-groups'
import type { BotItem } from './bot-items'

export const BOT_ITEM_BOARD_COLUMN_IDS = [
  'needs_you',
  'working',
  'waiting',
  'planned',
  'done'
] as const
export type BotItemBoardColumnId = (typeof BOT_ITEM_BOARD_COLUMN_IDS)[number]

const BOT_ITEM_BOARD_FOLD_IDS = ['snoozed', 'stale', 'canceled'] as const
export type BotItemBoardFoldId = (typeof BOT_ITEM_BOARD_FOLD_IDS)[number]

export type BotItemBoardColumn = {
  items: readonly BotItem[]
  folds: readonly { id: BotItemBoardFoldId; items: readonly BotItem[] }[]
}

export function botItemBoardColumn(
  groups: BotItemGroups,
  id: BotItemBoardColumnId
): BotItemBoardColumn {
  const withStatus = (items: readonly BotItem[], status: BotItem['status']): BotItem[] =>
    items.filter((item) => item.status === status)
  const folded: Record<BotItemBoardFoldId, BotItem[]> = {
    snoozed: withStatus(groups.snoozed, id),
    stale: withStatus(groups.stale, id),
    canceled: id === 'done' ? withStatus(groups.closed, 'canceled') : []
  }
  return {
    items: id === 'done' ? withStatus(groups.closed, 'done') : groups[id],
    folds: BOT_ITEM_BOARD_FOLD_IDS.flatMap((fold) =>
      folded[fold].length > 0 ? [{ id: fold, items: folded[fold] }] : []
    )
  }
}
