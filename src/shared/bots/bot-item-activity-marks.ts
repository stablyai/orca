// Activity's marks on one bot item in Needs you, in the bot's own event-id space so no device clock is involved.
// `seen`: newest event you read; `cleared`: events at or before it are hidden; `unread`: the event you re-marked unread.
export type BotItemActivityMark = { seen?: number; cleared?: number; unread?: number }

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

function normalizeMark(value: unknown): BotItemActivityMark | null {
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

export function normalizeBotItemActivityMarks(value: unknown): Record<string, BotItemActivityMark> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const out: Record<string, BotItemActivityMark> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value)) {
    if (count >= BOT_ITEM_ACTIVITY_MARKS_MAX) {
      break
    }
    const mark = key.split('\u0000').length === 3 ? normalizeMark(raw) : null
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
 * A bot's per-item marks after a device's changes (null deletes). A device sends its whole mark from its own
 * snapshot, so a field it didn't move must not undo another device's concurrent change to it.
 */
export function mergeBotItemActivityMarks(
  current: Readonly<Record<string, BotItemActivityMark>> | undefined,
  changes: Readonly<Record<string, BotItemActivityMark | null>>,
  /** The bot's own read cursor (`itemsSeen`): a stored `seen` at or below it decides nothing. */
  cursor = 0
): Record<string, BotItemActivityMark> {
  const next: Record<string, BotItemActivityMark> = { ...current }
  /** What this call writes: past the cap it goes last, so a new write (a Read included) is never what drops. */
  const incomingWrites = new Set<string>()
  for (const [uid, mark] of Object.entries(changes)) {
    const previous = next[uid]
    delete next[uid]
    const normalized = mark === null ? null : normalizeMark(mark)
    if (!normalized) {
      continue
    }
    incomingWrites.add(uid)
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
    if (Object.keys(merged).length > 0) {
      next[uid] = merged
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
