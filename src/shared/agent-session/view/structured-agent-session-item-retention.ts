import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'

// Above initial 300-row reads plus a page; trims remain pageable. Count own rows so hidden child output cannot crowd out the conversation.
export const MAX_RETAINED_OWN_ITEMS = 1024
// Bounds the memory and the rows every live delta re-derives the transcript over.
export const MAX_RETAINED_ITEMS = 4 * MAX_RETAINED_OWN_ITEMS

export function ownItemCount(items: readonly AgentJournalRenderItem[]): number {
  return items.reduce((count, item) => (isRootAgentJournalItem(item) ? count + 1 : count), 0)
}

// Live commits trim only past the limits by this margin, so most appends keep every row's position for incremental projection.
export const LIVE_TRIM_SLACK_OWN_ITEMS = 128

/** Whether trimming to `(ownLimit, cap)` would drop at least one row. */
export function hasExcessRetainedItems(
  items: readonly AgentJournalRenderItem[],
  ownLimit: number,
  cap: number
): boolean {
  return retainedStart(items, ownLimit, cap) > 0
}

/** Trim only through an own row; paged-in child rows at the head survive until an own row pushes them out. */
export function trimRetainedItems(
  items: AgentJournalRenderItem[],
  ownLimit: number,
  cap: number,
  slack = 0
): AgentJournalRenderItem[] {
  if (slack > 0 && retainedStart(items, ownLimit + slack, cap + 4 * slack) === 0) {
    return items
  }
  const start = retainedStart(items, ownLimit, cap)
  return start === 0 ? items : items.slice(start)
}

/** The own-row limit whose window, 4 rows per own one, holds every row from `sequence` on, up to the cap. */
export function ownItemLimitFrom(
  items: readonly AgentJournalRenderItem[],
  sequence: number
): number {
  let own = 0
  let total = 0
  // 4 rows round up to one own row, so the last 3 of the cap cannot raise the limit.
  while (total < Math.min(items.length, MAX_RETAINED_ITEMS - 3) && own < MAX_RETAINED_OWN_ITEMS) {
    const item = items[items.length - 1 - total]!
    if (item.sequence < sequence) {
      break
    }
    total += 1
    own += isRootAgentJournalItem(item) ? 1 : 0
  }
  return Math.max(own, Math.ceil(total / 4))
}

function retainedStart(
  items: readonly AgentJournalRenderItem[],
  ownLimit: number,
  cap: number
): number {
  const start = Math.max(0, items.length - cap)
  let own = 0
  for (let index = items.length - 1; index >= start; index -= 1) {
    if (!isRootAgentJournalItem(items[index])) {
      continue
    }
    own += 1
    if (own > ownLimit) {
      return wholeSequenceStart(items, index + 1)
    }
  }
  return wholeSequenceStart(items, start)
}

// Why: older pages are read before the oldest kept sequence, so a sequence cut in half could never be read back.
function wholeSequenceStart(items: readonly AgentJournalRenderItem[], start: number): number {
  if (start === 0 || start >= items.length) {
    return start
  }
  const cut = items[start - 1]!.sequence
  let next = start
  while (next < items.length && items[next]!.sequence === cut) {
    next += 1
  }
  if (next < items.length) {
    return next
  }
  // One sequence fills the whole window: keep it whole rather than empty the transcript.
  let back = start
  while (back > 0 && items[back - 1]!.sequence === cut) {
    back -= 1
  }
  return back
}

const MAX_RETAINED_SUBMISSIONS = 256

export type HistoryPageOrder = 'stale' | 'current'

// A split batch can publish a dispatch before its cursor advances. A page cannot undo that progress.
function wouldRewindDispatch(prior: AgentJournalSubmission, next: AgentJournalSubmission): boolean {
  if (next.dispatchState === 'accepted' || next.dispatchState === 'rejected') {
    return false
  }
  if (prior.dispatchState === 'accepted' || prior.dispatchState === 'rejected') {
    return true
  }
  if (prior.fence !== next.fence) {
    return prior.fence > next.fence
  }
  if ((prior.handedOverAt === undefined) !== (next.handedOverAt === undefined)) {
    return next.handedOverAt === undefined
  }
  return (
    prior.dispatchState === 'unknown' &&
    (next.dispatchState === 'pending' || (prior.recovered === true && !next.recovered))
  )
}

export function mergeSubmissions(
  current: readonly AgentJournalSubmission[],
  incoming: readonly AgentJournalSubmission[],
  items: readonly AgentJournalRenderItem[],
  pageOrder?: HistoryPageOrder
): AgentJournalSubmission[] {
  const byId = new Map(current.map((submission) => [submission.clientMessageId, submission]))
  for (const submission of incoming) {
    const prior = pageOrder && byId.get(submission.clientMessageId)
    if (prior && (pageOrder === 'stale' || wouldRewindDispatch(prior, submission))) {
      continue
    }
    byId.set(submission.clientMessageId, submission)
  }
  const sorted = [...byId.values()].sort((left, right) => left.submittedAt - right.submittedAt)
  const itemIds = new Set(
    items
      .filter((item) => item.body.kind === 'message' && item.body.role === 'user')
      .map((item) => item.itemId)
  )
  // Loaded user messages need their provider alias for durable turn attribution.
  return sorted.filter(
    (submission, index) =>
      index >= sorted.length - MAX_RETAINED_SUBMISSIONS ||
      itemIds.has(agentJournalSubmissionKey(submission.clientMessageId))
  )
}
