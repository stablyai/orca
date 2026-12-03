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

/**
 * A device's cleanup of one mark, which it inferred from its own view of the items: applied only while the host's
 * mark is still `from` (so a newer write by any device wins), and for `gone` (the item left Needs you) only while
 * the host's own item has left Needs you too (so a list read before another device's item can't delete its mark).
 */
export type BotItemActivityMarkPrune = {
  from: BotItemActivityMark
  to: BotItemActivityMark | null
  gone?: boolean
}

/** `marks` with each prune whose conditions hold applied; the same record when none applies. */
export function applyBotItemActivityMarkPrunes(
  marks: Readonly<Record<string, BotItemActivityMark>>,
  prunes: Readonly<Record<string, BotItemActivityMarkPrune>>,
  /** The pruned items, of those marked `gone`, still in Needs you on the host. */
  stillNeedingYou: ReadonlySet<string>
): Readonly<Record<string, BotItemActivityMark>> {
  let next: Record<string, BotItemActivityMark> | null = null
  for (const [uid, prune] of Object.entries(prunes)) {
    if (
      !Object.hasOwn(marks, uid) ||
      !sameBotItemActivityMark(marks[uid], prune.from) ||
      (prune.gone && stillNeedingYou.has(uid))
    ) {
      continue
    }
    next ??= { ...marks }
    const to = prune.to === null ? null : normalizeMark(prune.to)
    if (to) {
      next[uid] = to
    } else {
      delete next[uid]
    }
  }
  return next ?? marks
}

// A bot keeps marks for its Needs you items only; clients delete the rest as items leave, this bounds the record.
export const BOT_ITEM_ACTIVITY_MARKS_PER_BOT = 500

/** A bot's per-item marks after a device's changes (null deletes); the last write wins, as on every device. */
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
    if (!normalized) {
      continue
    }
    // Read is forward-only, as for agent rows: neither a stale item's lower `seen` nor a write without one (a
    // clear or unread from a device that never adopted it) can lower it. A `seen` the bot's cursor covers is
    // dropped by a write without one: that is the device pruning it. Clear and unread take the last write.
    const kept = Math.max(previous?.seen ?? 0, normalized.seen ?? 0)
    next[uid] =
      kept > 0 && (normalized.seen !== undefined || kept > cursor)
        ? { ...normalized, seen: kept }
        : normalized
  }
  const uids = Object.keys(next)
  for (let index = 0; index < uids.length - BOT_ITEM_ACTIVITY_MARKS_PER_BOT; index++) {
    delete next[uids[index]]
  }
  return next
}
