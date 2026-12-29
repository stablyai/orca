import type { Bot } from '../bot-types'
import type { BotItemActivityEntry } from './items/bot-item-activity'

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

export type BotItemScrollViewer = {
  shareViewer?: Bot['shareViewer']
  viewerAccountId?: string | null
  /** True on paired clients (mobile), where unattributed replies may belong to the host. */
  isPairedViewer?: boolean
}

export type BotItemLastReplyView = {
  /** Entries before this index fold behind "Show N earlier". */
  foldCutIndex: number
  scrollTarget: BotItemInitialScrollTarget
  /** Entries from this index onward stay expanded (unclamped); null when using default bottom behavior. */
  expandFromIndex: number | null
}

/** Matches `botItemActorName`'s identity rules so teammates' and host replies never count as your own. */
export function isOwnBotItemComment(
  entry: BotItemActivityEntry,
  viewer?: BotItemScrollViewer
): boolean {
  if (entry.kind !== 'comment' || entry.event.actor.kind !== 'owner') {
    return false
  }
  const { person } = entry.event.actor
  const looking = viewer?.shareViewer
  if (person) {
    const selfAccountId = looking?.accountId ?? viewer?.viewerAccountId
    return Boolean(selfAccountId && person.accountId === selfAccountId)
  }
  // Paired clients cannot distinguish unattributed host replies from same-account ones without host identity.
  return !looking && !viewer?.isPairedViewer
}

/** Index of the last comment authored by this viewer in the visible Activity list, or -1 if none. */
export function lastOwnerCommentIndex(
  entries: readonly BotItemActivityEntry[],
  viewer?: BotItemScrollViewer
): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (isOwnBotItemComment(entries[index]!, viewer)) {
      return index
    }
  }
  return -1
}

/** Atomically computes the fold boundary, expansion start, and initial scroll target from pre-fold visible entries. */
export function resolveBotItemLastReplyView(
  entries: readonly BotItemActivityEntry[],
  position: BotItemInitialScrollPosition,
  viewer?: BotItemScrollViewer
): BotItemLastReplyView {
  if (position === 'bottom') {
    return {
      foldCutIndex: 0,
      scrollTarget: { kind: 'bottom' },
      expandFromIndex: null
    }
  }
  const ownerIndex = lastOwnerCommentIndex(entries, viewer)
  if (ownerIndex === -1) {
    return {
      foldCutIndex: 0,
      scrollTarget: { kind: 'top' },
      expandFromIndex: 0
    }
  }
  const nextIndex = ownerIndex + 1
  if (nextIndex >= entries.length) {
    // Keep the viewer's final reply visible so Activity never looks empty on open.
    return {
      foldCutIndex: ownerIndex,
      scrollTarget: { kind: 'bottom' },
      expandFromIndex: ownerIndex
    }
  }
  return {
    foldCutIndex: nextIndex,
    scrollTarget: { kind: 'entry', entryKey: entries[nextIndex]!.key, index: nextIndex },
    expandFromIndex: nextIndex
  }
}

/** Where to position Activity on initial open for the configured scroll preference. */
export function resolveBotItemInitialScrollTarget(
  entries: readonly BotItemActivityEntry[],
  position: BotItemInitialScrollPosition,
  viewer?: BotItemScrollViewer
): BotItemInitialScrollTarget {
  return resolveBotItemLastReplyView(entries, position, viewer).scrollTarget
}
