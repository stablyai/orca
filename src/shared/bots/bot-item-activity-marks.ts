// Activity's marks on one bot item in Needs you, in the bot's own event-id space so no device clock is involved.
// `seen`: newest event you read; `cleared`: events at or before it are hidden; `unread`: the event you re-marked unread.
export type BotItemActivityMark = { seen?: number; cleared?: number; unread?: number }

/** A mark record with no prototype: any uid, `__proto__` and `constructor` included, is a plain key. */
function markRecord(): Record<string, BotItemActivityMark> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an empty object with no prototype holds no marks yet.
  return Object.create(null) as Record<string, BotItemActivityMark>
}

/** A copy of the record's own marks, with no prototype. */
export function copyBotItemActivityMarks(
  marks: Readonly<Record<string, BotItemActivityMark>> | undefined
): Record<string, BotItemActivityMark> {
  const out = markRecord()
  for (const uid of Object.keys(marks ?? {})) {
    out[uid] = marks![uid]
  }
  return out
}

/** The uid's own mark: never one the record inherits, such as `constructor` from a plain object. */
export function ownBotItemMark(
  marks: Readonly<Record<string, BotItemActivityMark>> | undefined,
  uid: string
): BotItemActivityMark | undefined {
  return marks && Object.hasOwn(marks, uid) ? marks[uid] : undefined
}

// Marks are pruned to items still in Needs you on every read; this only bounds bots that are never read again.
export const BOT_ITEM_ACTIVITY_MARKS_MAX = 2000

export function botItemActivityMarkKey(hostId: string, botId: string, uid: string): string {
  return `${hostId}\u0000${botId}\u0000${uid}`
}

/** The `hostId\0botId\0` prefix every mark of one bot starts with. */
export function botItemActivityMarkPrefix(hostId: string, botId: string): string {
  return `${hostId}\u0000${botId}\u0000`
}

/** The `hostId\0botId` a mark key belongs to: the bot's `botRefKey`. */
export function botItemActivityMarkBotKey(key: string): string {
  return key.slice(0, key.lastIndexOf('\u0000'))
}

/** Every mark key grouped by its bot's `botRefKey`, in one pass, so each bot reads only its own. */
export function botItemMarkKeysByBot(
  marks: Readonly<Record<string, BotItemActivityMark>>
): Map<string, string[]> {
  const byBot = new Map<string, string[]>()
  for (const key in marks) {
    const botKey = botItemActivityMarkBotKey(key)
    const keys = byBot.get(botKey)
    if (keys) {
      keys.push(key)
    } else {
      byBot.set(botKey, [key])
    }
  }
  return byBot
}

/** The most marks one `bots.items.owner.mark` call may carry. */
export const BOT_ITEM_ACTIVITY_MARKS_PER_CALL = 500

export function sameBotItemActivityMark(
  a: BotItemActivityMark | undefined,
  b: BotItemActivityMark | undefined
): boolean {
  return a?.seen === b?.seen && a?.cleared === b?.cleared && a?.unread === b?.unread
}

/** Whether two bots' mark records hold the same marks, whatever their order. */
export function sameBotItemActivityMarks(
  a: Readonly<Record<string, BotItemActivityMark>>,
  b: Readonly<Record<string, BotItemActivityMark>>
): boolean {
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameBotItemActivityMark(a[key], b[key]))
  )
}

const MARK_FIELDS = ['seen', 'cleared', 'unread'] as const

/** One mark's fields: safe positive integers only, unknown fields ignored; null when none is left. */
export function normalizeBotItemActivityMark(value: unknown): BotItemActivityMark | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  // Untrusted until each field is checked below; none of them exists on Object.prototype.
  const record: Readonly<Partial<Record<(typeof MARK_FIELDS)[number], unknown>>> = value
  const mark: BotItemActivityMark = {}
  for (const field of MARK_FIELDS) {
    const at = record[field]
    if (typeof at === 'number' && Number.isSafeInteger(at) && at > 0) {
      mark[field] = at
    }
  }
  return Object.keys(mark).length > 0 ? mark : null
}

/** Longest item uid a host keeps a mark for, as `bots.items.owner.mark` takes it. */
const BOT_ITEM_MARK_UID_MAX = 200

/**
 * A host's or phone's marks, keyed by bare item uid (`bot.itemActivityMarks`, a MARK reply): each entry
 * salvaged on its own, so one bad entry never loses the rest. Undefined when the value is absent, not an
 * object, or an array: that is "no marks kept" (an older host), never an empty record.
 */
export function normalizeBotItemActivityMarksByUid(
  value: unknown
): Record<string, BotItemActivityMark> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const out = markRecord()
  let count = 0
  for (const [uid, raw] of Object.entries(value)) {
    if (count >= BOT_ITEM_ACTIVITY_MARKS_MAX) {
      break
    }
    if (uid.length === 0 || uid.length > BOT_ITEM_MARK_UID_MAX || uid.includes('\u0000')) {
      continue
    }
    const mark = normalizeBotItemActivityMark(raw)
    if (mark) {
      out[uid] = mark
      count += 1
    }
  }
  return out
}

/** This device's cached marks, keyed `hostId\0botId\0uid`; anything unreadable reads as none. */
export function normalizeBotItemActivityMarks(value: unknown): Record<string, BotItemActivityMark> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const out = markRecord()
  let count = 0
  for (const [key, raw] of Object.entries(value)) {
    if (count >= BOT_ITEM_ACTIVITY_MARKS_MAX) {
      break
    }
    const mark = key.split('\u0000').length === 3 ? normalizeBotItemActivityMark(raw) : null
    if (mark) {
      out[key] = mark
      count += 1
    }
  }
  return out
}

/** What one marked item is now: null once it has left Needs you (or is gone). */
export type BotItemMarkFacts = {
  /** Its newest event by anyone but the owner. */
  othersLast: number
  /** Shown in Needs you: not snoozed and not stale. */
  listed: boolean
}

/**
 * The mark with what no longer decides anything dropped, from the item as it is now: every mark once the item
 * left Needs you; a manual unread once a newer event passed it, or while the item has no row (snoozed or stale);
 * and a read-only mark the bot's `cursor` covers (null: an older host keeps none). The same mark when nothing
 * drops; null when nothing is left. Only the item's current state decides, never a device's earlier view.
 */
export function prunedBotItemActivityMark(
  mark: BotItemActivityMark,
  facts: BotItemMarkFacts | null,
  cursor: number | null
): BotItemActivityMark | null {
  if (!facts) {
    return null
  }
  let next = mark
  if (mark.unread !== undefined && (facts.othersLast > mark.unread || !facts.listed)) {
    const { unread: _unread, ...rest } = mark
    next = rest
  }
  // Unread is `othersLast > seen && othersLast > mark.seen`: a mark.seen at or below the cursor decides nothing.
  if (
    next.cleared === undefined &&
    next.unread === undefined &&
    cursor !== null &&
    (next.seen ?? 0) <= cursor
  ) {
    return null
  }
  return next === mark || Object.keys(next).length > 0 ? next : null
}

// A bot keeps marks for its Needs you items only; clients delete the rest as items leave, this bounds the record.
export const BOT_ITEM_ACTIVITY_MARKS_PER_BOT = 500

/**
 * One uid's mark after a device's change. A device sends its whole mark from its own snapshot, so a field it
 * didn't move must not undo another device's concurrent change to it.
 */
function mergeOneMark(
  previous: BotItemActivityMark | undefined,
  mark: BotItemActivityMark | null,
  cursor: number
): BotItemActivityMark | null {
  const normalized = mark === null ? null : normalizeBotItemActivityMark(mark)
  if (!normalized) {
    return null
  }
  // Read is forward-only, as for agent rows: neither a stale item's lower `seen` nor a write without one (a
  // clear or unread from a device that never adopted it) can lower it. A `seen` the bot's cursor covers is
  // dropped by a write without one: that is the device pruning it.
  const merged: BotItemActivityMark = {}
  const seen = Math.max(previous?.seen ?? 0, normalized.seen ?? 0)
  if (seen > 0 && (normalized.seen !== undefined || seen > cursor)) {
    merged.seen = seen
  }
  // Clear is forward-only too: nothing un-clears, so a write without it is a device that hasn't adopted it.
  const cleared = Math.max(previous?.cleared ?? 0, normalized.cleared ?? 0)
  if (cleared > 0) {
    merged.cleared = cleared
  }
  // A stored unread on an event newer than any this write saw is another device's, unseen here, so it stays.
  const observed = Math.max(normalized.seen ?? 0, normalized.cleared ?? 0, normalized.unread ?? 0)
  const storedUnread =
    previous?.unread !== undefined && previous.unread > observed ? previous.unread : 0
  const unread = Math.max(normalized.unread ?? 0, storedUnread)
  // Clearing drops a manual unread at or before it, as it does locally: a hidden row must not light the bell.
  if (unread > cleared) {
    merged.unread = unread
  }
  return Object.keys(merged).length > 0 ? merged : null
}

/** A bot's per-item marks after a device's changes (null deletes), each uid's by `mergeOneMark`. */
export function mergeBotItemActivityMarks(
  current: Readonly<Record<string, BotItemActivityMark>> | undefined,
  changes: Readonly<Record<string, BotItemActivityMark | null>>,
  /** The bot's own read cursor (`itemsSeen`): a stored `seen` at or below it decides nothing. */
  cursor = 0
): Record<string, BotItemActivityMark> {
  const next = copyBotItemActivityMarks(current)
  /** What this call writes: past the cap it goes last, so a new write (a Read included) is never what drops. */
  const incomingWrites = new Set<string>()
  for (const uid of Object.keys(changes)) {
    const previous = next[uid]
    delete next[uid]
    const merged = mergeOneMark(previous, changes[uid], cursor)
    if (merged) {
      next[uid] = merged
      incomingWrites.add(uid)
    }
  }
  // Past the cap, oldest first: saved reads only, then saved clears and unreads, which the owner chose and a
  // missing mark would undo (the row back, or its dot gone), then this call's own writes. A call carries at most
  // as many marks as the cap, so the last pass only keeps the record bounded should either constant change.
  let over = Object.keys(next).length - BOT_ITEM_ACTIVITY_MARKS_PER_BOT
  const passes: ((uid: string, mark: BotItemActivityMark) => boolean)[] = [
    (uid, mark) =>
      !incomingWrites.has(uid) && mark.cleared === undefined && mark.unread === undefined,
    (uid) => !incomingWrites.has(uid),
    () => true
  ]
  for (const evicts of passes) {
    for (const uid of Object.keys(next)) {
      if (over <= 0) {
        return next
      }
      if (evicts(uid, next[uid])) {
        delete next[uid]
        over--
      }
    }
  }
  return next
}

/** A device's changes over the bot's marks, by the same per-uid rules, keeping every mark: the host bounds
 *  the union once, after its read cursor moves, by what each mark still decides. */
export function mergeBotItemActivityMarksUnbounded(
  current: Readonly<Record<string, BotItemActivityMark>> | undefined,
  changes: Readonly<Record<string, BotItemActivityMark | null>>,
  cursor: number
): Record<string, BotItemActivityMark> {
  const next = copyBotItemActivityMarks(current)
  for (const uid of Object.keys(changes)) {
    const merged = mergeOneMark(next[uid], changes[uid], cursor)
    if (merged) {
      next[uid] = merged
    } else {
      delete next[uid]
    }
  }
  return next
}

/** Plain code-unit order for uids, the same on every host and device (no locale). */
export function compareBotItemUids(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 0: `seen` only; 1: its strongest field is `cleared`; 2: it holds a manual `unread`. Lower goes first. */
function markClass(mark: BotItemActivityMark): 0 | 1 | 2 {
  return mark.unread !== undefined ? 2 : mark.cleared !== undefined ? 1 : 0
}

function markKey(mark: BotItemActivityMark): number {
  return Math.max(mark.seen ?? 0, mark.cleared ?? 0, mark.unread ?? 0)
}

type RankedMark = { uid: string; mark: BotItemActivityMark; key: number }

/** Eviction order: `seen`-only, then `cleared`, then `unread`; lower key first; the smaller uid first. */
function evictionOrder(a: RankedMark, b: RankedMark): number {
  return markClass(a.mark) - markClass(b.mark) || a.key - b.key || compareBotItemUids(a.uid, b.uid)
}

/** The marks past `limit` dropped in eviction order; the rest keep their record order. */
function evictPast(
  marks: Readonly<Record<string, BotItemActivityMark>>,
  candidates: readonly RankedMark[],
  limit: number
): Record<string, BotItemActivityMark> {
  const over = Object.keys(marks).length - limit
  if (over <= 0) {
    return copyBotItemActivityMarks(marks)
  }
  const evicted = new Set(
    [...candidates]
      .sort(evictionOrder)
      .slice(0, over)
      .map((entry) => entry.uid)
  )
  const out = markRecord()
  for (const uid of Object.keys(marks)) {
    if (!evicted.has(uid)) {
      out[uid] = marks[uid]
    }
  }
  return out
}

/**
 * The marks that still decide something, at most 500. For an item still in Needs you (`live`, by its newest event
 * by anyone but the owner, snoozed and stale included): an active clear (`cleared >= ol`), an active manual unread
 * (`unread === ol`), and a read of its newest event (`seen >= ol`), even one the bot's cursor covers: a device whose
 * open visit holds an older cursor still reads the row by it. Any other field, and a mark on an item that left
 * Needs you, goes. A uid this edit `named` that the snapshot doesn't hold keeps its fields unjudged. Past 500:
 * `seen`-only marks go first, then `cleared`, then `unread`, each by `ol` ascending, the smaller uid first on a tie.
 */
export function retainBotItemActivityMarks(
  union: Readonly<Record<string, BotItemActivityMark>>,
  live: ReadonlyMap<string, number>,
  named: ReadonlySet<string>
): Record<string, BotItemActivityMark> {
  const kept = markRecord()
  const ranked: RankedMark[] = []
  for (const uid of Object.keys(union)) {
    const mark = union[uid]
    const ol = live.get(uid)
    if (ol === undefined) {
      if (named.has(uid)) {
        kept[uid] = mark
        ranked.push({ uid, mark, key: markKey(mark) })
      }
      continue
    }
    const next: BotItemActivityMark = {}
    if (mark.seen !== undefined && mark.seen >= ol) {
      next.seen = mark.seen
    }
    if (mark.cleared !== undefined && mark.cleared >= ol) {
      next.cleared = mark.cleared
    }
    if (mark.unread !== undefined && mark.unread === ol) {
      next.unread = mark.unread
    }
    if (Object.keys(next).length > 0) {
      kept[uid] = next
      ranked.push({ uid, mark: next, key: ol })
    }
  }
  return evictPast(kept, ranked, BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
}

/**
 * The marks bounded to 500 without a snapshot to judge them by, so nothing is judged irrelevant: every mark this
 * edit named stays (at most 500 per call), and the rest are kept `unread` first, then `cleared`, then `seen`-only,
 * each by its highest event descending. A tie keeps the larger uid, so the smaller one goes first, as in
 * `retainBotItemActivityMarks`.
 */
export function boundBotItemActivityMarksWithoutSnapshot(
  union: Readonly<Record<string, BotItemActivityMark>>,
  named: ReadonlySet<string>
): Record<string, BotItemActivityMark> {
  const ranked: RankedMark[] = []
  for (const uid of Object.keys(union)) {
    if (!named.has(uid)) {
      ranked.push({ uid, mark: union[uid], key: markKey(union[uid]) })
    }
  }
  return evictPast(union, ranked, BOT_ITEM_ACTIVITY_MARKS_PER_BOT)
}
