// The per-surface ordered entry log the native queues keep beside their pending queues: every
// message the session fed, in transcript order, with the two corrections the pending queue
// alone cannot make. A delete is a generation boundary — held entries ranked before it die with
// the generation they describe, entries ranked after it belong to a replacement create and
// survive — and a create whose rank precedes a boundary already logged must not resurrect the
// generation the delete ended.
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

// The helpers read `order` only, so the atom log's `message`-shaped entries fit them too.
type Ranked = { order: A2uiTranscriptRank | undefined }

/** Transcript order, then arrival order. */
export function orderedA2uiEntries<T extends Ranked>(entries: readonly T[]): T[] {
  return sortA2uiTranscriptOrder(entries, (entry) => entry.order)
}

/** The highest rank the log has applied; an append below it replays the surface from scratch. */
export function maxA2uiRank(
  a: A2uiTranscriptRank | undefined,
  b: A2uiTranscriptRank
): A2uiTranscriptRank {
  return a === undefined || compareA2uiTranscriptRanks(a, b) < 0 ? b : a
}

/** True when `rank` precedes a delete the log already holds: the create behind it is an older
 *  generation mounting late, and replaying it would resurrect what the delete ended. */
export function precedesA2uiDelete<T extends Ranked & { value: unknown }>(
  entries: readonly T[],
  isDelete: (value: T['value']) => boolean,
  rank: A2uiTranscriptRank
): boolean {
  return entries.some(
    (entry) =>
      entry.order !== undefined &&
      compareA2uiTranscriptRanks(entry.order, rank) < 0 &&
      isDelete(entry.value)
  )
}

/** The held entries a delete keeps: the ones ranked at or after it — the replacement generation.
 *  Entries ranked before it, and the unranked ones that arrived before it, described the
 *  generation the delete ended. */
export function heldA2uiAfterDelete<T extends Ranked>(
  entries: readonly T[],
  rank: A2uiTranscriptRank
): T[] {
  return entries.filter(
    (entry) => entry.order !== undefined && compareA2uiTranscriptRanks(entry.order, rank) >= 0
  )
}
