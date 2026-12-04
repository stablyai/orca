// One bot's read-state intents in the order its owner made them: per-item mark edits and Mark all read. Only the
// head is ever sent, and the next one goes once its call settles, so the host applies them in the same order.
// Pure: the caller owns the queues (one per `hostId\0botId`) and the seq counter.
import {
  BOT_ITEM_ACTIVITY_MARKS_PER_CALL,
  type BotItemActivityMark
} from './bot-item-activity-marks'

export type BotItemMarkPatch = Record<string, BotItemActivityMark | null>

export type BotItemIntentEntry<ReadAll> =
  | {
      kind: 'marks'
      /** The newest intent merged into it: the call carries it, and the host's fence moves to it. */
      seq: number
      marks: BotItemMarkPatch
      /** On its way: nothing merges into it any more. */
      sent: boolean
    }
  | {
      kind: 'readAll'
      seq: number
      token: symbol
      /** The newest event the click covered. */
      through: number
      sent: boolean
      readAll: ReadAll
    }

export type BotItemIntentQueue<ReadAll> = {
  entries: BotItemIntentEntry<ReadAll>[]
  /** The newest seq of an Unread made in this queue, so an older Mark all read never resends over it. */
  manualUnreadAfter: number | null
}

export function emptyBotItemIntentQueue<ReadAll>(): BotItemIntentQueue<ReadAll> {
  return { entries: [], manualUnreadAfter: null }
}

/**
 * Adds an edit of per-item marks. It joins the last entry when that is an unsent marks edit with room for it (one
 * call's worth), never across a Mark all read; `unread`: the edit marks an item Unread. Each entry goes in one call
 * under its own seq, so a host's fence takes the entries of a long edit one after another.
 */
export function enqueueBotItemMarks<ReadAll>(
  queue: BotItemIntentQueue<ReadAll>,
  seq: number,
  marks: Readonly<BotItemMarkPatch>,
  unread: boolean
): void {
  const tail = queue.entries.at(-1)
  const added = Object.keys(marks)
  if (
    tail?.kind === 'marks' &&
    !tail.sent &&
    Object.keys(tail.marks).length +
      added.filter((uid) => !Object.hasOwn(tail.marks, uid)).length <=
      BOT_ITEM_ACTIVITY_MARKS_PER_CALL
  ) {
    Object.assign(tail.marks, marks)
    tail.seq = seq
  } else {
    queue.entries.push({ kind: 'marks', seq, marks: { ...marks }, sent: false })
  }
  if (unread) {
    queue.manualUnreadAfter = seq
  }
}

/** A mark with the reads and manual unreads at or below `through` dropped, as Mark all read up to it makes them. */
function withoutCovered(mark: BotItemActivityMark, through: number): BotItemActivityMark | null {
  const next: BotItemActivityMark = {}
  if (mark.seen !== undefined && mark.seen > through) {
    next.seen = mark.seen
  }
  if (mark.cleared !== undefined) {
    next.cleared = mark.cleared
  }
  if (mark.unread !== undefined && mark.unread > through) {
    next.unread = mark.unread
  }
  return Object.keys(next).length > 0 ? next : null
}

/**
 * Adds a Mark all read. Every older edit not yet sent loses what it covers (a read or Unread at or below
 * `through`), so an Unread made before the click is never sent after it; a clear and anything above `through`
 * stay, ahead of it. An edit on its way is left alone: the Mark all read waits behind it.
 */
export function enqueueBotItemReadAll<ReadAll>(
  queue: BotItemIntentQueue<ReadAll>,
  seq: number,
  through: number,
  token: symbol,
  readAll: ReadAll
): void {
  queue.entries = queue.entries.flatMap((entry) => {
    if (entry.kind !== 'marks' || entry.sent) {
      return [entry]
    }
    const marks: BotItemMarkPatch = {}
    for (const [uid, mark] of Object.entries(entry.marks)) {
      const kept = mark === null ? null : withoutCovered(mark, through)
      if (mark === null || kept !== null) {
        marks[uid] = kept
      }
    }
    return Object.keys(marks).length > 0 ? [{ ...entry, marks }] : []
  })
  queue.entries.push({ kind: 'readAll', seq, token, through, sent: false, readAll })
}

/** The entry to send next, or null while the head is on its way (or there is none). */
export function nextBotItemIntent<ReadAll>(
  queue: BotItemIntentQueue<ReadAll>
): BotItemIntentEntry<ReadAll> | null {
  const head = queue.entries[0]
  return head && !head.sent ? head : null
}

/** Takes the head off once its call settled, however it ended; the next entry may go. */
export function settleBotItemIntent<ReadAll>(
  queue: BotItemIntentQueue<ReadAll>,
  entry: BotItemIntentEntry<ReadAll>
): void {
  if (queue.entries[0] === entry) {
    queue.entries.shift()
  } else {
    queue.entries = queue.entries.filter((queued) => queued !== entry)
  }
}

/** Whether a Mark all read may be sent (again): no Unread was made after its click. */
export function mayResendBotItemReadAll<ReadAll>(
  queue: BotItemIntentQueue<ReadAll>,
  entry: Extract<BotItemIntentEntry<ReadAll>, { kind: 'readAll' }>
): boolean {
  return queue.manualUnreadAfter === null || queue.manualUnreadAfter < entry.seq
}

/** Whether an edit of the item is queued and not yet on its way. */
export function hasQueuedBotItemEdit<ReadAll>(
  queue: BotItemIntentQueue<ReadAll> | undefined,
  uid: string
): boolean {
  return Boolean(
    queue?.entries.some(
      (entry) => entry.kind === 'marks' && !entry.sent && Object.hasOwn(entry.marks, uid)
    )
  )
}
