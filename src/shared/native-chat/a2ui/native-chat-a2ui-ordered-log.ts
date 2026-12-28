// The per-surface ordered entry log the native queues keep beside their pending queues: every
// message the session fed, in transcript order, with the three corrections the pending queue
// alone cannot make. A delete is a generation boundary — held entries before it die with the
// generation they describe, entries after it belong to a replacement create and survive, ranked
// first and by position within the row when ranks tie — and a create whose rank precedes a
// boundary already logged must not resurrect the generation the delete ended.
import {
  compareA2uiTranscriptRanks,
  sortA2uiTranscriptOrder,
  type A2uiTranscriptRank
} from './native-chat-a2ui-order'

export type A2uiOrderedEntry<T> = {
  value: T
  order: A2uiTranscriptRank | undefined
  seq: number
}

// The helpers read `order` and `seq` only, so the atom log's `message`-shaped entries fit too.
type Ranked = { order: A2uiTranscriptRank | undefined; seq: number }

/** Transcript order, then arrival order. */
export function orderedA2uiEntries<T extends Ranked>(entries: readonly T[]): T[] {
  return sortA2uiTranscriptOrder(entries, (entry) => entry.order)
}

/** The highest rank the log has applied; an append below it replays the surface from the
 *  append's rank up. */
export function maxA2uiRank(
  a: A2uiTranscriptRank | undefined,
  b: A2uiTranscriptRank
): A2uiTranscriptRank {
  return a === undefined || compareA2uiTranscriptRanks(a, b) < 0 ? b : a
}

/** True when the create behind `rank` precedes a delete the log already holds: replaying it
 *  would resurrect the generation that delete ended. */
export function precedesA2uiDelete<T extends Ranked & { value: unknown }>(
  entries: readonly T[],
  isDelete: (value: T['value']) => boolean,
  rank: A2uiTranscriptRank
): boolean {
  return entries.some(
    (entry) =>
      entry.order !== undefined &&
      isDelete(entry.value) &&
      compareA2uiTranscriptRanks(entry.order, rank) > 0
  )
}

/**
 * The held entries a delete keeps: the ones ranked after it — the replacement generation — and,
 * on a tied rank, the ones positioned after the delete within its row. Entries before it, and
 * the unranked ones that arrived before it, described the generation the delete ended. Entries
 * for another surface are never the delete's concern.
 */
export function heldA2uiAfterDelete<T extends Ranked>(
  entries: readonly T[],
  rank: A2uiTranscriptRank,
  seq: number,
  isTarget: (entry: T) => boolean
): T[] {
  return entries.filter((entry) => {
    if (!isTarget(entry)) {
      return true
    }
    if (entry.order === undefined) {
      return entry.seq > seq
    }
    const order = compareA2uiTranscriptRanks(entry.order, rank)
    return order !== 0 ? order > 0 : entry.seq > seq
  })
}

/**
 * The ordered slice a late append still has to land: from the append's rank up, because the
 * entries below it already sit in the surface. The leading create stays out of the slice —
 * re-applying it replaces the live model and drops unsent user input — while a generation
 * boundary inside the slice recreates the surface it belongs to.
 */
export function fromA2uiRank<T extends Ranked>(
  entries: readonly T[],
  rank: A2uiTranscriptRank
): T[] {
  const sorted = orderedA2uiEntries(entries)
  const at = sorted.findIndex(
    (entry) => entry.order !== undefined && compareA2uiTranscriptRanks(entry.order, rank) >= 0
  )
  return at === -1 ? [] : sorted.slice(at)
}
