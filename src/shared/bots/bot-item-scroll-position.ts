import type { BotItemActivityEntry } from './bot-item-activity'

/** Where a bot item's Activity opens: at the bottom (default) or right after the owner's last reply. */
export type BotItemInitialScrollPosition = 'bottom' | 'last-reply'

export const DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION: BotItemInitialScrollPosition = 'bottom'

export function normalizeBotItemInitialScrollPosition(
  value: unknown
): BotItemInitialScrollPosition {
  return value === 'last-reply' ? 'last-reply' : DEFAULT_BOT_ITEM_INITIAL_SCROLL_POSITION
}

export type BotItemInitialScrollTarget =
  | { kind: 'bottom' }
  | { kind: 'top' }
  | { kind: 'entry'; entryKey: string; index: number }

/** Index of the last owner comment in the visible Activity list, or -1 if the owner hasn't commented. */
export function lastOwnerCommentIndex(entries: readonly BotItemActivityEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!
    if (entry.kind === 'comment' && entry.event.actor.kind === 'owner') {
      return index
    }
  }
  return -1
}

/** Where to position Activity on initial open for the configured scroll preference. */
export function resolveBotItemInitialScrollTarget(
  entries: readonly BotItemActivityEntry[],
  position: BotItemInitialScrollPosition
): BotItemInitialScrollTarget {
  if (position === 'bottom') {
    return { kind: 'bottom' }
  }
  const ownerIndex = lastOwnerCommentIndex(entries)
  if (ownerIndex === -1) {
    return { kind: 'top' }
  }
  const nextIndex = ownerIndex + 1
  if (nextIndex >= entries.length) {
    return { kind: 'bottom' }
  }
  return { kind: 'entry', entryKey: entries[nextIndex]!.key, index: nextIndex }
}
