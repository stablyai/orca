// Which sent comments a read of the item's Activity shows, so they stop being pending.
import type { BotItemPendingComment } from './bot-item-pending-comment-uploads'
import { botItemCommentImages, parseBotItemEventId, type BotItemEvent } from './bot-items'

export function botItemPendingCommentText(entry: BotItemPendingComment): string {
  return typeof entry.event.data.text === 'string' ? entry.event.data.text : ''
}

/** The sent comments the read shows now, in send order. By the host's event id, or by the request id
 *  the host stored with it; on an older host, a refused one whose call ended after the host stored it
 *  (a timeout) by the owner's next comment after it with the same text and image count, never one
 *  another comment's answer named. A comment's event is the floor
 *  only for comments sent after it: `floors` holds that floor for each one still pending. `confirmed`:
 *  those the read names by the host's event or request id, not by their words, each with that event.
 *  `readTo`: the item's newest event, when the read goes further than `events`. */
export function botItemPendingCommentsShownByRead(
  entries: readonly BotItemPendingComment[],
  events: readonly BotItemEvent[],
  readTo?: string | null
): { done: Set<string>; confirmed: Map<string, string>; floors: Map<string, number> } {
  const newest = Math.max(
    (readTo && parseBotItemEventId(readTo)) || 0,
    ...events.map((event) => parseBotItemEventId(event.id) ?? 0)
  )
  const answered = new Set(entries.flatMap((entry) => (entry.eventId ? [entry.eventId] : [])))
  const done = new Set<string>()
  const confirmed = new Map<string, string>()
  const floors = new Map<string, number>()
  let floor = 0
  for (const entry of entries) {
    const after = Math.max(entry.after, floor)
    if (entry.eventId) {
      // At or before the read's newest event: on this page, or on one not loaded.
      if ((parseBotItemEventId(entry.eventId) ?? Number.POSITIVE_INFINITY) <= newest) {
        done.add(entry.event.id)
        confirmed.set(entry.event.id, entry.eventId)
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
        confirmed.set(entry.event.id, match.id)
      }
      floor = Math.max(floor, parseBotItemEventId(match.id) ?? 0)
    } else {
      floors.set(entry.event.id, after)
    }
  }
  return { done, confirmed, floors }
}
