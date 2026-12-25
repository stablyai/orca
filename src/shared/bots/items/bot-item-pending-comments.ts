// A comment shows in the item's Activity the moment it is sent, before the host has it: it stays as
// sent until the item's read shows the host's event, and one the host refused stays with Retry. They
// live outside the view, per item, so leaving the item (Back, a step, closing the panel) loses none.
import type * as React from 'react'
import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import { BOT_ITEM_LIMITS, parseBotItemEventId, type BotItemEvent } from './bot-items'
import {
  botItemPendingCommentsShownByRead,
  botItemPendingCommentText
} from './bot-item-pending-comments-shown'
import {
  applyPreparedBotItemUpload,
  BOT_ITEM_UPLOAD_STALL_TIMEOUT_MS,
  discardBotItemPendingUpload,
  hasBotItemPendingUpload,
  pendingCommentImages,
  prepareBotItemPendingUpload,
  registerBotItemPendingUpload,
  releaseBotItemPendingUpload,
  type BotItemPendingComment,
  type BotItemPendingCommentDelivery,
  type BotItemPendingComments,
  type BotItemPendingCommentUpload,
  type BotItemPendingIntent
} from './bot-item-pending-comment-uploads'
import { hasErrorCode } from '../../errors/errno-code'

export {
  botItemPendingCommentText,
  BOT_ITEM_UPLOAD_STALL_TIMEOUT_MS,
  type BotItemPendingComment,
  type BotItemPendingCommentDelivery,
  type BotItemPendingComments,
  type BotItemPendingCommentUpload,
  type BotItemPendingIntent
}

export function canRetryBotItemPendingComment(entry: BotItemPendingComment): boolean {
  return entry.failed && !entry.mayHaveArrived
}

/** A post's rejection when the connection dropped after the comment went out. */
export class BotItemCommentMayHaveArrived extends Error {}

const NONE: readonly BotItemPendingComment[] = []
const pendingByItem = new Map<string, readonly BotItemPendingComment[]>()
const listeners = new Map<string, Set<() => void>>()
// One queue per item, so its comments reach the host in the order they were sent.
const queues = new Map<string, Promise<void>>()
let sent = 0

function nextPendingId(): string {
  sent += 1
  return `pending:${sent}`
}

function read(key: string): readonly BotItemPendingComment[] {
  return pendingByItem.get(key) ?? NONE
}

function write(
  key: string,
  change: (prev: readonly BotItemPendingComment[]) => readonly BotItemPendingComment[]
): void {
  const prev = read(key)
  const next = change(prev)
  if (next.length === prev.length && next.every((entry, index) => entry === prev[index])) {
    return
  }
  if (next.length === 0) {
    pendingByItem.delete(key)
  } else {
    pendingByItem.set(key, next)
  }
  listeners.get(key)?.forEach((listener) => listener())
}

function update(key: string, id: string, change: Partial<BotItemPendingComment> | null): void {
  write(key, (prev) =>
    change === null
      ? prev.filter((entry) => entry.event.id !== id)
      : prev.map((entry) => (entry.event.id === id ? { ...entry, ...change } : entry))
  )
}

function deliver(
  key: string,
  entry: BotItemPendingComment,
  delivery: BotItemPendingCommentDelivery
): void {
  const { id } = entry.event
  const queued = (queues.get(key) ?? Promise.resolve()).then(async () => {
    let toPost = read(key).find((candidate) => candidate.event.id === id)
    if (!toPost) {
      return
    }
    const preparing = prepareBotItemPendingUpload(id)
    if (preparing) {
      const outcome = await preparing
      const latest = read(key).find((candidate) => candidate.event.id === id)
      if (outcome.status === 'discarded' || !latest) {
        return
      }
      if (outcome.status === 'stalled' || outcome.status === 'failed') {
        update(key, id, {
          failed: true,
          uploadState: 'failed',
          uploadFailureReason: outcome.status === 'stalled' ? 'stalled' : undefined
        })
        return
      }
      toPost = applyPreparedBotItemUpload(latest, outcome)
      update(key, id, {
        originalText: toPost.originalText,
        rewrittenTextPaths: toPost.rewrittenTextPaths,
        paths: toPost.paths,
        event: toPost.event,
        uploadState: undefined,
        uploadFailureReason: undefined
      })
      releaseBotItemPendingUpload(id)
    }
    try {
      const eventId = hostEventId(await delivery.post(toPost))
      toPost.delivered?.(toPost)
      // No event: the host had nothing to add, so nothing waits to show.
      const waits = eventId !== null && delivery.showsTaken?.() !== false
      update(key, id, waits ? { eventId, failed: false } : null)
    } catch (error: unknown) {
      const waiting = read(key).find((candidate) => candidate.event.id === id)
      if (!waiting || waiting.eventId) {
        // Only the reply was lost: a read showed the host has it.
        return
      }
      const replaced = toPost.questionId !== null && hasErrorCode(error, 'item_changed')
      if (replaced) {
        update(key, id, null)
        delivery.returnText(toPost.originalText ?? botItemPendingCommentText(toPost), toPost)
        delivery.refresh()
        delivery.failed(error, replaced)
        return
      }
      update(
        key,
        id,
        error instanceof BotItemCommentMayHaveArrived && !toPost.requestId
          ? { failed: true, mayHaveArrived: true }
          : { failed: true }
      )
      delivery.failed(error, replaced)
    }
  })
  // Never rejects, so a throwing callback cannot strand the comments queued behind it.
  const tail = queued.catch((error: unknown) =>
    console.error('[bot-item-comments] delivery failed', error)
  )
  queues.set(key, tail)
  void tail.then(() => queues.get(key) === tail && queues.delete(key))
}

function dropShownByRead(
  key: string,
  { done, confirmed, floors }: ReturnType<typeof botItemPendingCommentsShownByRead>
): void {
  write(key, (prev) =>
    prev.flatMap((entry) => {
      if (done.has(entry.event.id)) {
        // The read names it, as when the post returned (its answer may have been lost): the
        // same cleanup, which takes only answers still as sent. A match by its words alone
        // (an older host) isn't proof enough to drop picks that may be unsent.
        if (confirmed.has(entry.event.id)) {
          entry.delivered?.(entry)
        }
        return []
      }
      const after = floors.get(entry.event.id) ?? entry.after
      return [after > entry.after ? { ...entry, after } : entry]
    })
  )
}

/** For a read of the item outside its view, up to `readTo`: the sent comments it shows are the host's
 *  now. With a view open they stay, as taken, until that view's own read shows them. */
export function reconcileBotItemPendingComments(
  key: string,
  events: readonly BotItemEvent[],
  readTo: string | null,
  viewOpen: boolean
): void {
  const shown = botItemPendingCommentsShownByRead(read(key), events, readTo)
  if (!viewOpen) {
    dropShownByRead(key, shown)
    return
  }
  write(key, (prev) =>
    prev.map((entry) => {
      const eventId = shown.confirmed.get(entry.event.id)
      if (!eventId || entry.eventId) {
        return entry
      }
      entry.delivered?.(entry)
      return { ...entry, eventId, failed: false }
    })
  )
}

/** The event the oldest sent comment not matched with the host's came after; null when all are. */
export function oldestUnmatchedBotItemPendingAfter(key: string): number | null {
  const unmatched = read(key).filter((entry) => entry.eventId === null)
  return unmatched.length > 0 ? Math.min(...unmatched.map((entry) => entry.after)) : null
}

// A read can confirm a comment before its post returns; what the owner typed since is not its answer.
function runOnce(
  delivered: NonNullable<BotItemPendingComment['delivered']>
): NonNullable<BotItemPendingComment['delivered']> {
  let ran = false
  return (entry) => {
    if (!ran) {
      ran = true
      delivered(entry)
    }
  }
}

/** The hook takes each app's own React, as the phone's bundle resolves `react` apart from this file's. */
export function createBotItemPendingCommentsHook({
  useEffect,
  useSyncExternalStore
}: Pick<typeof React, 'useEffect' | 'useSyncExternalStore'>) {
  /** `key`: one item on one host. */
  return function useBotItemPendingComments(
    key: string,
    events: readonly BotItemEvent[],
    delivery: BotItemPendingCommentDelivery
  ): BotItemPendingComments {
    const entries = useSyncExternalStore(
      (listener) => {
        const set = listeners.get(key) ?? new Set()
        set.add(listener)
        listeners.set(key, set)
        return () => {
          set.delete(listener)
          if (set.size === 0) {
            listeners.delete(key)
          }
        }
      },
      () => read(key)
    )
    const shownByRead = botItemPendingCommentsShownByRead(entries, events)
    const { done } = shownByRead
    // Once the read shows them they are the host's: they leave the store, and comments sent after them
    // keep their floor.
    useEffect(() => {
      if (done.size > 0) {
        dropShownByRead(key, shownByRead)
      }
    })

    return {
      shown: done.size > 0 ? entries.filter((entry) => !done.has(entry.event.id)) : entries,
      send: (text, paths, after, questionId, plain = false, skills = [], skipped = [], intent) => {
        const entry: BotItemPendingComment = {
          event: {
            id: nextPendingId(),
            kind: 'commented',
            actor: { kind: 'owner', ...(delivery.person ? { person: delivery.person } : {}) },
            data: {
              text,
              images: pendingCommentImages(paths)
            },
            at: Date.now()
          },
          paths,
          after: after ? (parseBotItemEventId(after) ?? 0) : 0,
          eventId: null,
          requestId: delivery.requestIds ? createNonSecureContextUuid() : null,
          questionId: questionId && delivery.questionIds ? questionId : null,
          ...(questionId ? { origin: questionId } : {}),
          plain: plain && delivery.plain,
          ...(delivery.skills && skills.length > 0 ? { skills } : {}),
          // Only with the ask it answers named: skipped lines are that ask's.
          ...(delivery.skipped && delivery.questionIds && questionId && skipped.length > 0
            ? { skipped }
            : {}),
          ...(intent ? { intent } : {}),
          ...(delivery.delivered ? { delivered: runOnce(delivery.delivered) } : {}),
          failed: false
        }
        const upload = delivery.prepareAttachments?.(entry) ?? null
        if (upload) {
          entry.uploadState = 'uploading'
          registerBotItemPendingUpload(entry.event.id, upload)
        }
        write(key, (prev) => [...prev, entry])
        deliver(key, entry, delivery)
      },
      retry: (id) => {
        const entry = read(key).find((candidate) => candidate.event.id === id)
        if (entry && canRetryBotItemPendingComment(entry)) {
          if (botItemPendingCommentText(entry).length > BOT_ITEM_LIMITS.text) {
            delivery.failed(
              new Error(`Comment must be at most ${BOT_ITEM_LIMITS.text} characters.`),
              false
            )
            return
          }
          const uploadChange = hasBotItemPendingUpload(id)
            ? { uploadState: 'uploading' as const, uploadFailureReason: undefined }
            : {}
          update(key, id, { failed: false, retriedAt: Date.now(), ...uploadChange })
          deliver(key, entry, delivery)
        }
      },
      discard: (id) => {
        const entry = read(key).find((candidate) => candidate.event.id === id)
        discardBotItemPendingUpload(id)
        // It may be on the host: what it answered isn't offered to send again.
        if (entry?.mayHaveArrived) {
          entry.delivered?.(entry)
        }
        update(key, id, null)
      }
    }
  }
}

function hostEventId(result: unknown): string | null {
  return typeof result === 'object' &&
    result !== null &&
    'eventId' in result &&
    typeof result.eventId === 'string'
    ? result.eventId
    : null
}
