// Snoozed and stale bot items, both derived from an item's times and never stored as a status.
import { botItemHasOpenWork, isOpenBotItemStatus, type BotItem } from './bot-items'

export const BOT_ITEM_STALE_DAY_CHOICES = [3, 5, 7, 14] as const
export const BOT_ITEM_DEFAULT_STALE_DAYS = 5

export const BOT_ITEM_DAY_MS = 24 * 60 * 60_000

/** Snoozed is derived, never a status: an open item whose wake time hasn't come. */
export function isBotItemSnoozed(
  item: Pick<BotItem, 'status' | 'snoozedUntil'>,
  now: number
): boolean {
  return isOpenBotItemStatus(item.status) && item.snoozedUntil !== null && item.snoozedUntil > now
}

/** What the row's age, its order and the stale clock count from: its last activity, or the time it
 *  came back from a snooze when that is later. */
export function botItemActivityAt(
  item: Pick<BotItem, 'lastActivityAt' | 'snoozedUntil'>,
  now: number
): number {
  return item.snoozedUntil !== null && item.snoozedUntil <= now
    ? Math.max(item.lastActivityAt, item.snoozedUntil)
    : item.lastActivityAt
}

type StaleItem = Pick<BotItem, 'status' | 'lastActivityAt' | 'snoozedUntil' | 'links'>

/**
 * Stale is derived, never a status: Planned, In progress, or Waiting with no open work (live
 * worker, active wait, or open/draft PR), untouched for the bot's stale days. `null` days: never.
 * Needs you and snoozed items are never stale.
 */
export function isBotItemStale(item: StaleItem, staleDays: number | null, now: number): boolean {
  return (
    staleDays !== null &&
    !isBotItemSnoozed(item, now) &&
    (item.status === 'planned' || item.status === 'working' || item.status === 'waiting') &&
    now - botItemActivityAt(item, now) >= staleDays * BOT_ITEM_DAY_MS &&
    !botItemHasOpenWork(item)
  )
}

/** Whole days since last activity (at least 1) when stale, else null. */
export function botItemStaleAgeDays(
  item: StaleItem,
  staleDays: number | null,
  now: number
): number | null {
  return isBotItemStale(item, staleDays, now)
    ? Math.max(1, Math.floor((now - botItemActivityAt(item, now)) / BOT_ITEM_DAY_MS))
    : null
}
