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

/** One mark from an untrusted source (a host's reply), or null when it holds none. */
export function normalizeBotItemActivityMark(value: unknown): BotItemActivityMark | null {
  return normalizeMark(value)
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

// A bot keeps marks for its Needs you items only; clients delete the rest as items leave, this bounds the record.
export const BOT_ITEM_ACTIVITY_MARKS_PER_BOT = 500

/**
 * A bot's per-item marks after a device's changes (null deletes). A device sends its whole mark, which may predate
 * another device's write, so each field merges in event-id space rather than taking the last write.
 */
export function mergeBotItemActivityMarks(
  current: Readonly<Record<string, BotItemActivityMark>> | undefined,
  changes: Readonly<Record<string, BotItemActivityMark | null>>,
  /** The bot's own read cursor (`itemsSeen`): a stored `seen` at or below it decides nothing. */
  cursor = 0
): Record<string, BotItemActivityMark> {
  const next: Record<string, BotItemActivityMark> = { ...current }
  for (const [uid, mark] of Object.entries(changes)) {
    const previous = next[uid]
    delete next[uid]
    const normalized = mark === null ? null : normalizeMark(mark)
    if (normalized) {
      next[uid] = mergeMark(previous, normalized, cursor)
    }
  }
  const uids = Object.keys(next)
  for (let index = 0; index < uids.length - BOT_ITEM_ACTIVITY_MARKS_PER_BOT; index++) {
    delete next[uids[index]]
  }
  return next
}

function mergeMark(
  previous: BotItemActivityMark | undefined,
  incoming: BotItemActivityMark,
  cursor: number
): BotItemActivityMark {
  const merged: BotItemActivityMark = {}
  // Read is forward-only, as for agent rows: neither a stale item's lower `seen` nor a write without one (a
  // clear or unread from a device that never adopted it) can lower it. A `seen` the bot's cursor covers is
  // dropped by a write without one: that is the device pruning it.
  const seen = Math.max(previous?.seen ?? 0, incoming.seen ?? 0)
  if (seen > 0 && (incoming.seen !== undefined || seen > cursor)) {
    merged.seen = seen
  }
  // Clear is forward-only too: no device un-clears, so a write without it never knew it.
  const cleared = Math.max(previous?.cleared ?? 0, incoming.cleared ?? 0)
  if (cleared > 0) {
    merged.cleared = cleared
  }
  const unread = mergedUnread(previous, incoming)
  // A cleared row is hidden and must not keep the bell lit, whichever device's write came last.
  if (unread > cleared) {
    merged.unread = unread
  }
  return merged
}

/**
 * A stored unread a write doesn't carry survives unless the write's own read or clear reaches it: Read, Clear
 * and Unread keep an unread on a newer event than their row, and a Clear carries no read past what it clears
 * except a read the sending device made itself and the host hasn't shown it yet (one batched with the Clear,
 * or one whose own send failed), so the payload alone says what it covers, the same on a retry or once edits
 * are batched. A write carrying an unread doesn't lower a stored one. Without per-write versions a read the
 * device adopted rather than made still counts as its own when sent as is (a re-read of a manual unread, or
 * prune): a known limit.
 */
function mergedUnread(
  previous: BotItemActivityMark | undefined,
  incoming: BotItemActivityMark
): number {
  const stored = previous?.unread ?? 0
  if (incoming.unread !== undefined) {
    return Math.max(stored, incoming.unread)
  }
  return stored > Math.max(incoming.seen ?? 0, incoming.cleared ?? 0) ? stored : 0
}
