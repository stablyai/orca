import type { BotItemPendingComment } from './bot-item-pending-comment-uploads'
import { botItemCommentImages, parseBotItemEventId, type BotItemEvent } from './bot-items'

/** The sent comments the read shows now, in send order. By the host's event id, or by the request id
 *  the host stored with it; on an older host, a refused one whose call ended after the host stored it
 *  (a timeout) by the owner's next comment after it with the same text and image count, never one
 *  another comment's answer named. A comment's event is the floor
 *  only for comments sent after it: `floors` holds that floor for each one still pending. `confirmed`:
 *  those the read names by the host's event or request id, not by their words. */
export function botItemPendingCommentsShownByRead(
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

export function firstFailedBotItemComment(
  entries: readonly BotItemPendingComment[],
  events: readonly BotItemEvent[],
  hasEarlier: boolean
): BotItemPendingComment | 'earlier' | undefined {
  if (!entries.some(canRetryBotItemPendingComment)) {
    return undefined
  }
  const { done } = botItemPendingCommentsShownByRead(entries, events)
  // A recovered comment gets a new request id. Check for the original receipt back to send time.
  const oldest = hasEarlier ? (parseBotItemEventId(events[0]?.id ?? '') ?? Infinity) : 0
  let needsEarlier = false
  for (const entry of entries) {
    if (!canRetryBotItemPendingComment(entry) || done.has(entry.event.id)) {
      continue
    }
    if (entry.uploadState === 'failed' || oldest <= entry.after) {
      return entry
    }
    needsEarlier = true
  }
  return needsEarlier ? 'earlier' : undefined
}

export function botItemPendingCommentText(entry: BotItemPendingComment): string {
  return typeof entry.event.data.text === 'string' ? entry.event.data.text : ''
}
