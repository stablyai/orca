// A comment shows in the item's Activity the moment it is sent, before the host has it: it stays as
// sent until the item's read shows the host's event, and one the host refused stays with Retry. They
// live outside the view, per item, so leaving the item (Back, a step, closing the panel) loses none.
import type * as React from 'react'
import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import {
  BOT_ITEM_LIMITS,
  botItemCommentImages,
  parseBotItemEventId,
  type BotItemEvent
} from './bot-items'
import {
  applyPreparedBotItemUpload,
  discardBotItemPendingUpload,
  hasBotItemPendingUpload,
  pendingCommentImages,
  prepareBotItemPendingUpload,
  registerBotItemPendingUpload,
  releaseBotItemPendingUpload,
  type BotItemPendingComment,
  type BotItemPendingCommentDelivery,
  type BotItemPendingComments,
  type BotItemPendingIntent
} from './bot-item-pending-comment-uploads'
import { hasErrorCode } from '../../errors/errno-code'

export type {
  BotItemPendingComment,
  BotItemPendingCommentDelivery,
  BotItemPendingComments,
  BotItemPendingIntent
}

/** The sent comments the read shows now, in send order. By the host's event id, or by the request id
 *  the host stored with it; on an older host, a refused one whose call ended after the host stored it
 *  (a timeout) by the owner's next comment after it with the same text and image count, never one
 *  another comment's answer named. A comment's event is the floor
 *  only for comments sent after it: `floors` holds that floor for each one still pending. `confirmed`:
 *  those the read names by the host's event or request id, not by their words. */
function botItemPendingCommentsShownByRead(
  entries: readonly BotItemPendingComment[],
  events: readonly BotItemEvent[]
): { done: Set<string>; confirmed: Set<string>; floors: Map<string, number> } {
  const ids = new Set(events.map((event) => event.id))
  const answered = new Set(entries.flatMap((entry) => (entry.eventId ? [entry.eventId] : [])))
  const done = new Set<string>()
  const confirmed = new Set<string>()
  const floors = new Map<string, number>()
  let floor = 0
  for (const entry of entries) {
    const after = Math.max(entry.after, floor)
    if (entry.eventId) {
      if (ids.has(entry.eventId)) {
        done.add(entry.event.id)
        confirmed.add(entry.event.id)
        floor = Math.max(floor, parseBotItemEventId(entry.eventId) ?? 0)
      } else {
        floors.set(entry.event.id, after)
      }
      continue
    }
    // A host that took a request id names it; on an older one only a refused comment is matched by
    // its text: one still in flight is the host's answer to wait for, never a guess.
    const match = entry.requestId
      ? events.find((event) => event.data.requestId === entry.requestId)
      : entry.failed && entry.uploadState !== 'failed'
        ? events.find(
            (event) =>
              !answered.has(event.id) &&
              event.kind === 'commented' &&
              event.actor.kind === 'owner' &&
              (parseBotItemEventId(event.id) ?? 0) > after &&
              event.data.text === botItemPendingCommentText(entry) &&
              botItemCommentImages(event.data).length === entry.paths.length
          )
        : undefined
    if (match) {
      done.add(entry.event.id)
      if (entry.requestId) {
        confirmed.add(entry.event.id)
      }
      floor = Math.max(floor, parseBotItemEventId(match.id) ?? 0)
    } else {
      floors.set(entry.event.id, after)
    }
  }
  return { done, confirmed, floors }
}

export function canRetryBotItemPendingComment(entry: BotItemPendingComment): boolean {
  return entry.failed && !entry.mayHaveArrived
}

export function botItemPendingCommentText(entry: BotItemPendingComment): string {
  return typeof entry.event.data.text === 'string' ? entry.event.data.text : ''
}

/** A post's rejection when the connection dropped after the comment went out. */
export class BotItemCommentMayHaveArrived extends Error {}

const NONE: readonly BotItemPendingComment[] = []
const pendingByItem = new Map<string, readonly BotItemPendingComment[]>()
const listeners = new Map<string, Set<() => void>>()
// One queue per item, so its comments reach the host in the order they were sent.
const queues = new Map<string, Promise<void>>()
let keep: ((key: string, entries: readonly BotItemPendingComment[]) => void) | null = null

/** Has an app save an item's pending comments as they change, for `returnBotItemPendingComments`. */
export function keepBotItemPendingComments(save: NonNullable<typeof keep>): void {
  keep = save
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
  keep?.(key, next)
}

/** Puts back comments the app kept when it closed. Whether the host has one is only known by its request id. */
export function returnBotItemPendingComments(
  key: string,
  kept: readonly BotItemPendingComment[]
): void {
  write(key, (prev) => {
    const held = new Set(prev.map((entry) => entry.event.id))
    const returned = kept
      .filter((entry) => !held.has(entry.event.id))
      .map((entry) => ({
        ...entry,
        failed: true,
        returned: true as const,
        ...(entry.requestId ? {} : { mayHaveArrived: true as const })
      }))
    return returned.length > 0 ? [...returned, ...prev] : prev
  })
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
      delivery.delivered?.(toPost)
      // No event: the host had nothing to add, so nothing waits to show.
      update(key, id, eventId ? { eventId, failed: false } : null)
    } catch (error: unknown) {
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
    const { done, confirmed, floors } = botItemPendingCommentsShownByRead(entries, events)
    // Once the read shows them they are the host's: they leave the store, and comments sent after them
    // keep their floor.
    useEffect(() => {
      if (done.size > 0) {
        write(key, (prev) =>
          prev.flatMap((entry) => {
            if (done.has(entry.event.id)) {
              // The read names it, as when the post returned (its answer may have been lost): the
              // same cleanup, which takes only answers still as sent. A match by its words alone
              // (an older host) isn't proof enough to drop picks that may be unsent.
              if (confirmed.has(entry.event.id)) {
                delivery.delivered?.(entry)
              }
              return []
            }
            const after = floors.get(entry.event.id) ?? entry.after
            return [after > entry.after ? { ...entry, after } : entry]
          })
        )
      }
    })

    return {
      shown: done.size > 0 ? entries.filter((entry) => !done.has(entry.event.id)) : entries,
      send: (text, paths, after, questionId, plain = false, skills = [], skipped = [], intent) => {
        const entry: BotItemPendingComment = {
          event: {
            id: `pending:${createNonSecureContextUuid()}`,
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
          update(key, id, {
            failed: false,
            returned: undefined,
            retriedAt: Date.now(),
            ...uploadChange
          })
          deliver(key, entry, delivery)
        }
      },
      discard: (id) => {
        const entry = read(key).find((candidate) => candidate.event.id === id)
        discardBotItemPendingUpload(id)
        // It may be on the host: what it answered isn't offered to send again.
        if (entry?.mayHaveArrived) {
          delivery.delivered?.(entry)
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
