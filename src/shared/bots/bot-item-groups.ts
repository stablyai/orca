// How a bot's Items tab groups its items: Needs you, In progress, Waiting, Planned, Snoozed, Stale and
// Closed. Rows changed since the owner last opened the tab come first, then the latest change; Snoozed,
// soonest back first.
import type { BotItemsStale } from '../bot-types'
import { botItemReaches, compareBotItemPlaces, type BotItemPlace } from './bot-item-merge'
import { shownRowCount } from '../list-overflow'
import {
  BOT_ITEM_DEFAULT_STALE_DAYS,
  botItemActivityAt,
  isBotItemSnoozed,
  isBotItemStale,
  parseBotItemEventId,
  type BotItem
} from './bot-items'

/** Rows a group shows before "Show N more". */
export const BOT_ITEM_GROUP_ROWS = 5

/** The desktop's Show more step: first the rest of the loaded rows, then a loaded page's worth. */
export function botItemGroupPageStep(shown: number, loaded: number): number {
  return shown < loaded ? loaded - shown : Math.max(BOT_ITEM_GROUP_ROWS, loaded)
}

/** A group's "Show N more": the rows it shows next, and whether the host must send more first,
 *  counting the row the never-hide-one rule adds past the step. */
export function botItemGroupNextStep({
  shown,
  step,
  loaded,
  total
}: {
  shown: number
  step: number
  loaded: number
  total: number
}): { shown: number; read: boolean } {
  const next = shown + step
  return { shown: next, read: shownRowCount(total, next) > loaded }
}

export const BOT_ITEM_GROUP_IDS = [
  'needs_you',
  'working',
  'waiting',
  'planned',
  'snoozed',
  'stale',
  'closed'
] as const
export type BotItemGroupId = (typeof BOT_ITEM_GROUP_IDS)[number]

/** Groups that start folded on the desktop and the phone; the rest start open. */
export const BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT: ReadonlySet<BotItemGroupId> = new Set([
  'planned',
  'snoozed',
  'stale',
  'closed'
])

export type BotItemGroups = Record<BotItemGroupId, BotItem[]>

/** The tab's filter: chats and bots (null: all), and only what needs the owner. */
export type BotItemFilter = {
  chatIds: readonly string[] | null
  botIds: readonly string[] | null
  needsYou: boolean
}

export const BOT_ITEM_NO_FILTER: BotItemFilter = { chatIds: null, botIds: null, needsYou: false }

export function isBotItemFilterOn(filter: BotItemFilter): boolean {
  return filter.chatIds !== null || filter.botIds !== null || filter.needsYou
}

/** The bot's stale setting in days; null: never. */
export function botItemStaleDays(stale: BotItemsStale | undefined): number | null {
  return stale === 'never' ? null : (stale ?? BOT_ITEM_DEFAULT_STALE_DAYS)
}

/** Changed by anyone but the owner since the owner last opened this bot's Items tab. */
export function isBotItemUnseen(
  item: Pick<BotItem, 'othersLastEventId'>,
  seenEventId: string
): boolean {
  return (
    (parseBotItemEventId(item.othersLastEventId) ?? 0) > (parseBotItemEventId(seenEventId) ?? 0)
  )
}

export function botItemGroupOf(
  item: BotItem,
  staleDays: number | null,
  now: number
): BotItemGroupId {
  if (item.status === 'done' || item.status === 'canceled') {
    return 'closed'
  }
  if (isBotItemSnoozed(item, now)) {
    return 'snoozed'
  }
  return isBotItemStale(item, staleDays, now) ? 'stale' : item.status
}

/** Whether an item belongs to any of `chatIds` directly or via a Home Chat handoff (`madeBy.chatId`). */
export function botItemInChats(
  item: Pick<BotItem, 'chat' | 'madeBy'>,
  chatIds: readonly string[]
): boolean {
  return (
    chatIds.includes(item.chat.id) ||
    (item.chat.kind === 'home' && item.madeBy != null && chatIds.includes(item.madeBy.chatId))
  )
}

export function filterBotItems(items: readonly BotItem[], filter: BotItemFilter): BotItem[] {
  return items.filter(
    (item) =>
      (filter.chatIds === null || botItemInChats(item, filter.chatIds)) &&
      (filter.botIds === null || filter.botIds.includes(item.owner.botId)) &&
      (!filter.needsYou || item.status === 'needs_you')
  )
}

/** Each item by the Dispatches it links, the lineage's newest too, so a worker's ask finds its item. */
export function botItemsByDispatch(items: readonly BotItem[]): Map<string, BotItem> {
  const byDispatch = new Map<string, BotItem>()
  for (const item of items) {
    for (const link of item.links) {
      if (link.kind === 'dispatch') {
        byDispatch.set(link.ref, item)
        if (link.latest) {
          byDispatch.set(link.latest, item)
        }
      }
    }
  }
  return byDispatch
}

export function groupBotItems(
  items: readonly BotItem[],
  staleDays: number | null,
  now: number,
  seenEventId: string
): BotItemGroups {
  return groupBotsItems([{ items, staleDays, seenEventId }], now)
}

/** Several bots' items in one set of groups, a group's members' merged: each item grouped by its own
 *  bot's stale setting and marked changed by its own bot's seen mark, then ordered as one bot's are. */
export function groupBotsItems(
  bots: readonly { items: readonly BotItem[]; staleDays: number | null; seenEventId: string }[],
  now: number
): BotItemGroups {
  const groups: BotItemGroups = {
    needs_you: [],
    working: [],
    waiting: [],
    planned: [],
    snoozed: [],
    stale: [],
    closed: []
  }
  const unseenUids = new Set<string>()
  for (const { items, staleDays, seenEventId } of bots) {
    for (const item of items) {
      groups[botItemGroupOf(item, staleDays, now)].push(item)
      if (isBotItemUnseen(item, seenEventId)) {
        unseenUids.add(item.uid)
      }
    }
  }
  for (const [id, rows] of Object.entries(groups)) {
    if (id === 'snoozed') {
      rows.sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || b.number - a.number)
    } else {
      sortBotItemRows(rows, now, unseenUids)
    }
  }
  return groups
}

export function sortBotItemRows(
  rows: BotItem[],
  now: number,
  unseenUids: ReadonlySet<string>
): BotItem[] {
  const unseen = (item: BotItem) => Number(unseenUids.has(item.uid))
  return rows.sort(
    (a, b) =>
      unseen(b) - unseen(a) ||
      botItemActivityAt(b, now) - botItemActivityAt(a, now) ||
      b.number - a.number
  )
}

export type BotClosedRows = {
  closed: readonly BotItem[]
  more: boolean
  end?: BotItemPlace | null
}

/** A member's next page may precede any row below its cursor, including ties on activity. */
export function botItemsClosedInTimeOrder(bots: readonly BotClosedRows[]): BotItem[] {
  let cutoff: BotItemPlace | null = null
  for (const bot of bots) {
    if (!bot.more) {
      continue
    }
    let end = bot.end
    if (!end) {
      for (const item of bot.closed) {
        if (!end || !botItemReaches(item, end)) {
          end = { at: item.lastActivityAt, number: item.number }
        }
      }
    }
    if (end && (!cutoff || compareBotItemPlaces(end, cutoff) > 0)) {
      cutoff = end
    }
  }
  return bots
    .flatMap(({ closed }) => closed)
    .filter((item) => !cutoff || botItemReaches(item, cutoff))
    .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt || b.number - a.number)
}

/** The tab's badge: items in Needs you that aren't snoozed. */
export function botItemsNeedingOwner(
  items: readonly BotItem[],
  staleDays: number | null,
  now: number
): number {
  return items.filter((item) => botItemGroupOf(item, staleDays, now) === 'needs_you').length
}
