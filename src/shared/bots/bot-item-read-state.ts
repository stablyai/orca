// Whether a bot's Needs you item is read, and how one edit moves the bot's read cursor (`itemsSeen`) and its
// per-item marks. The cursor is a watermark: it never passes an unread item the owner is counted for, so a
// visit can raise it but never reads anything; read state above it lives in the per-item marks.
import type { BotItemsStale } from '../bot-types'
import { botItemStaleDays } from './bot-item-groups'
import { isBotItemSnoozed, isBotItemStale, parseBotItemEventId, type BotItem } from './bot-items'
import {
  boundBotItemActivityMarksWithoutSnapshot,
  copyBotItemActivityMarks,
  ownBotItemMark,
  mergeBotItemActivityMarksUnbounded,
  retainBotItemActivityMarks,
  sameBotItemActivityMarks,
  type BotItemActivityMark
} from './bot-item-activity-marks'

/** Cleared until someone else moves the item past the event it was cleared at. */
export function isBotItemMarkCleared(ol: number, mark: BotItemActivityMark | undefined): boolean {
  return mark?.cleared !== undefined && ol <= mark.cleared
}

/**
 * Unread: someone else (`ol`, the item's newest event by anyone but the owner) moved it after both the bot's
 * cursor and your own read of it, or you re-marked that event unread; never while cleared. A `null` cursor is a
 * host too old to keep one: every item is a to-do. `0` is a cursor that has seen nothing yet.
 */
export function isBotItemMarkUnread(
  ol: number,
  cursor: number | null,
  mark: BotItemActivityMark | undefined
): boolean {
  if (cursor === null) {
    return true
  }
  if (ol <= 0 || isBotItemMarkCleared(ol, mark)) {
    return false
  }
  return mark?.unread === ol || (ol > cursor && ol > (mark?.seen ?? 0))
}

/** The cursor alone reads the item: no `seen` mark is needed for it. */
export function isBotItemMarkCovered(
  ol: number,
  cursor: number | null,
  mark: BotItemActivityMark | undefined
): boolean {
  return cursor !== null && ol <= cursor && mark?.unread !== ol
}

/** One of the bot's items in Needs you (snoozed and stale included), as the host's snapshot reads it. */
export type BotItemNeedsYouRow = {
  uid: string
  lastActivityAt: number
  snoozedUntil: number | null
  /** Its newest event by anyone but the owner; 0 when only the owner acted. */
  othersLastEventId: number
}

/** The bot's Needs you rows and the newest event on the host, read together. */
export type BotItemsNeedsYouSnapshot = {
  rows: readonly BotItemNeedsYouRow[]
  /** The host's newest item event, any bot's: every later event has a greater id. */
  latest: number
}

/** Counted: Needs you and neither snoozed nor stale at `now`, as the bot's Needs you count has it. */
export function isBotItemRowCounted(
  row: BotItemNeedsYouRow,
  staleDays: number | null,
  now: number
): boolean {
  const item = { status: 'needs_you' as const, links: [], ...row }
  return !isBotItemSnoozed(item, now) && !isBotItemStale(item, staleDays, now)
}

/**
 * The highest cursor that passes no unread counted item: one below the oldest one's `ol`, or `latest` when none
 * is unread. Judged against the cursor before the edit and the marks after it.
 */
export function botItemsReadWatermark(
  rows: readonly BotItemNeedsYouRow[],
  latest: number,
  now: number,
  itemsStale: BotItemsStale | undefined,
  marks: Readonly<Record<string, BotItemActivityMark>>,
  cursor: number
): number {
  const staleDays = botItemStaleDays(itemsStale)
  let oldest: number | null = null
  for (const row of rows) {
    const ol = row.othersLastEventId
    if (
      (oldest === null || ol < oldest) &&
      isBotItemRowCounted(row, staleDays, now) &&
      isBotItemMarkUnread(ol, cursor, ownBotItemMark(marks, row.uid))
    ) {
      oldest = ol
    }
  }
  return oldest === null ? latest : Math.max(0, oldest - 1)
}

/** What one read-state call asks of the bot. */
export type BotItemReadEdit = {
  /** Per-item marks by uid; null deletes one. */
  marks?: Readonly<Record<string, BotItemActivityMark | null>>
  /** An older client's explicit cursor: capped at the watermark. */
  seenEventId?: number
  /** Mark all read: every counted item up to `through` is read, its manual unread dropped. */
  readAll?: { through: number }
}

export type BotItemReadEditBot = {
  itemsSeen?: number
  itemActivityMarks?: Record<string, BotItemActivityMark>
  itemsStale?: BotItemsStale
}

/** Every counted row with `0 < ol <= through` read: a manual unread at or below `through` dropped, a clear kept. */
function applyReadAll(
  union: Record<string, BotItemActivityMark>,
  snapshot: BotItemsNeedsYouSnapshot,
  now: number,
  itemsStale: BotItemsStale | undefined,
  through: number
): Record<string, BotItemActivityMark> {
  const staleDays = botItemStaleDays(itemsStale)
  const next = copyBotItemActivityMarks(union)
  for (const row of snapshot.rows) {
    const ol = row.othersLastEventId
    if (ol <= 0 || ol > through || !isBotItemRowCounted(row, staleDays, now)) {
      continue
    }
    const { unread, ...rest } = ownBotItemMark(next, row.uid) ?? {}
    const read: BotItemActivityMark = {
      ...rest,
      seen: Math.max(rest.seen ?? 0, ol)
    }
    next[row.uid] = unread !== undefined && unread > through ? { ...read, unread } : read
  }
  return next
}

/**
 * One read-state edit, pure: the marks merged, Mark all read applied, the cursor raised to the watermark (an
 * explicit `seenEventId` capped at it) but never past the snapshot's newest event, then the marks kept that still
 * decide something. Without a snapshot the cursor stays and the marks are only bounded. Null: nothing changed.
 */
export function applyBotItemReadEdit(
  current: BotItemReadEditBot,
  snapshot: BotItemsNeedsYouSnapshot | null,
  now: number,
  edit: BotItemReadEdit
): {
  itemActivityMarks: Record<string, BotItemActivityMark>
  itemsSeen: number
} | null {
  const cursor = current.itemsSeen ?? 0
  const named = new Set(Object.keys(edit.marks ?? {}))
  let union = mergeBotItemActivityMarksUnbounded(
    current.itemActivityMarks,
    edit.marks ?? {},
    cursor
  )
  if (edit.readAll && snapshot) {
    union = applyReadAll(union, snapshot, now, current.itemsStale, edit.readAll.through)
  }
  let next = cursor
  let marks: Record<string, BotItemActivityMark>
  if (snapshot) {
    const watermark = botItemsReadWatermark(
      snapshot.rows,
      snapshot.latest,
      now,
      current.itemsStale,
      union,
      cursor
    )
    const target =
      edit.seenEventId !== undefined ? Math.min(edit.seenEventId, watermark) : watermark
    next = Math.max(cursor, Math.min(snapshot.latest, target))
    const live = new Map(snapshot.rows.map((row) => [row.uid, row.othersLastEventId]))
    marks = retainBotItemActivityMarks(union, live, named)
  } else {
    marks = boundBotItemActivityMarksWithoutSnapshot(union, named)
  }
  return next === cursor && sameBotItemActivityMarks(current.itemActivityMarks ?? {}, marks)
    ? null
    : { itemActivityMarks: marks, itemsSeen: next }
}

/** Clients whose newest applied read-state call a bot remembers: enough for one owner's windows and phone. */
export const BOT_ITEM_INTENT_FENCE_MAX = 8

/** A client's read-state call, numbered in the order its user made them. */
export type BotItemIntent = { client: string; seq: number }

/** Each client's newest applied call as `[client, seq]`, least recently advanced first. A list, not an object
 *  keyed by client: any 1-64 character id is a client, `__proto__` included, and an object would also list
 *  integer-like ids such as `"1"` first, here and through JSON, whatever order they were advanced in. No release
 *  wrote the object form; a bot record holding one reads as no fence (`BotSchema`). */
export type BotItemIntentFence = readonly (readonly [client: string, seq: number])[]

function appliedIntentSeq(
  fence: BotItemIntentFence | undefined,
  client: string
): number | undefined {
  return fence?.find((entry) => entry[0] === client)?.[1]
}

/** Whether a read-state call from this client is no newer than a call of its own the bot already applied. */
export function isBotItemIntentStale(
  fence: BotItemIntentFence | undefined,
  intent: BotItemIntent
): boolean {
  const applied = appliedIntentSeq(fence, intent.client)
  return applied !== undefined && intent.seq <= applied
}

/** The fence after applying `intent`: the client's newest seq, moved last, the least recently advanced past 8
 *  dropped. Null when it already holds that seq or a newer one. */
export function advanceBotItemIntentFence(
  fence: BotItemIntentFence | undefined,
  intent: BotItemIntent
): [string, number][] | null {
  const applied = appliedIntentSeq(fence, intent.client)
  if (applied !== undefined && applied >= intent.seq) {
    return null
  }
  const next: [string, number][] = (fence ?? [])
    .filter((entry) => entry[0] !== intent.client)
    .map(([client, seq]) => [client, seq])
  next.push([intent.client, intent.seq])
  return next.slice(-BOT_ITEM_INTENT_FENCE_MAX)
}

/** The mark after reading the item's latest event; also drops a manual unread on that event or an older one. */
export function readBotItemMarkPatch(
  mark: BotItemActivityMark | undefined,
  item: Pick<BotItem, 'othersLastEventId'>
): BotItemActivityMark | null {
  const othersLast = parseBotItemEventId(item.othersLastEventId) ?? 0
  const { unread, ...rest } = mark ?? {}
  const next = othersLast > (rest.seen ?? 0) ? { ...rest, seen: othersLast } : rest
  // A manual unread on an event newer than the row read (another window's, on a list this one hasn't read) stays.
  const kept = unread !== undefined && unread > othersLast ? { ...next, unread } : next
  return Object.keys(kept).length > 0 ? kept : null
}
