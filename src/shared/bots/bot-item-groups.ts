// How a bot's Items tab groups its items: Needs you, In progress, Waiting, Planned, Snoozed, Stale and
// Closed. Rows changed since the owner last opened the tab come first, then the latest change; Snoozed,
// soonest back first.
import type { BotItemsStale } from '../bot-types'
import { shownRowCount } from '../list-overflow'
import {
  BOT_ITEM_DEFAULT_STALE_DAYS,
  botItemActivityAt,
  isBotItemSnoozed,
  isBotItemStale,
  parseBotItemEventId,
  type BotItem
} from './items/bot-items'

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

/** The newest event read in each item opened since the list opened, by uid. */
export type BotItemReadMarks = ReadonlyMap<string, string>

export const NO_BOT_ITEM_READ_MARKS: BotItemReadMarks = new Map()

const isLaterEvent = (eventId: string, than: string): boolean =>
  (parseBotItemEventId(eventId) ?? 0) > (parseBotItemEventId(than) ?? 0)

export function withBotItemRead(
  marks: BotItemReadMarks,
  { uid, lastEventId }: Pick<BotItem, 'uid' | 'lastEventId'>
): BotItemReadMarks {
  return isLaterEvent(lastEventId, marks.get(uid) ?? '')
    ? new Map(marks).set(uid, lastEventId)
    : marks
}

/** Changed by anyone but the owner since the owner last opened this bot's Items tab, or the item itself. */
export function isBotItemUnseen(
  item: Pick<BotItem, 'uid' | 'othersLastEventId'>,
  seenEventId: string,
  readMarks: BotItemReadMarks = NO_BOT_ITEM_READ_MARKS
): boolean {
  return (
    isLaterEvent(item.othersLastEventId, seenEventId) &&
    isLaterEvent(item.othersLastEventId, readMarks.get(item.uid) ?? '')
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
  const unseenItems = new Set<BotItem>()
  for (const { items, staleDays, seenEventId } of bots) {
    for (const item of items) {
      groups[botItemGroupOf(item, staleDays, now)].push(item)
      if (isBotItemUnseen(item, seenEventId)) {
        unseenItems.add(item)
      }
    }
  }
  const unseen = (item: BotItem) => Number(unseenItems.has(item))
  const activity = (item: BotItem) => botItemActivityAt(item, now)
  for (const [id, rows] of Object.entries(groups)) {
    rows.sort(
      id === 'snoozed'
        ? (a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || b.number - a.number
        : (a, b) => unseen(b) - unseen(a) || activity(b) - activity(a) || b.number - a.number
    )
  }
  return groups
}

/** Several bots' loaded Closed items as one list in time order, newest first. Each bot pages its own,
 *  so an item older than the loaded end of a bot with more pages waits: that bot's next page may hold
 *  newer ones. `more`: the bot has Closed pages not read yet; `endAt`: its loaded end's last activity,
 *  when known (else its oldest loaded item's). */
export function botItemsClosedInTimeOrder(
  bots: readonly { closed: readonly BotItem[]; more: boolean; endAt?: number | null }[]
): BotItem[] {
  const tails = bots.flatMap(({ closed, more, endAt }) =>
    !more
      ? []
      : endAt != null
        ? [endAt]
        : closed.length > 0
          ? [Math.min(...closed.map((item) => item.lastActivityAt))]
          : []
  )
  const cutoff = tails.length > 0 ? Math.max(...tails) : -Infinity
  return bots
    .flatMap(({ closed }) => closed)
    .filter((item) => item.lastActivityAt >= cutoff)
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
