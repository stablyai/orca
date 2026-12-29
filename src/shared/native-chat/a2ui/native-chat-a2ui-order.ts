// The transcript order a pending-update queue replays in: virtualization and stream completion
// mount rows out of sequence, the transcript does not. The rank is the message's canonical
// position in its source's sequence space — journal position first, then the transcript file's
// own order, then the timestamp — because crash recovery can backdate a timestamp a later
// sequence already carries, and the two sequence spaces are not interchangeable numbers. A
// missing rank holds its arrival slot while the ranked ones sort into the remaining positions:
// a pairwise tie on undefined would make the order non-transitive and reverse the ranked
// entries around a hole.
import type { AgentJournalPosition } from '../../agent-session/journal/agent-session-journal-types'

export type A2uiTranscriptRank = {
  /** The sequence space: 0 journal, 1 transcript file, 2 clock. Compared before sequence. */
  space: number
  sequence: number
  index: number
  /** The fence's line within its message, when the rank came from a fence: fences in one
   *  message share space, sequence and index, and this breaks their tie. */
  fence?: number
}

/** The row's canonical transcript order, when its message carries one. */
export function a2uiTranscriptRankOf(message: {
  journalPosition?: AgentJournalPosition
  transcriptOrder?: number
  transcriptOrderIndex?: number
  timestamp?: number | null
}): A2uiTranscriptRank | undefined {
  const position = message.journalPosition
  if (position !== undefined) {
    return { space: 0, sequence: position.sequence, index: position.index }
  }
  if (message.transcriptOrder !== undefined) {
    return { space: 1, sequence: message.transcriptOrder, index: message.transcriptOrderIndex ?? 0 }
  }
  return message.timestamp == null ? undefined : { space: 2, sequence: message.timestamp, index: 0 }
}

export function compareA2uiTranscriptRanks(
  left: A2uiTranscriptRank,
  right: A2uiTranscriptRank
): number {
  return (
    left.space - right.space ||
    left.sequence - right.sequence ||
    left.index - right.index ||
    (left.fence ?? 0) - (right.fence ?? 0)
  )
}

/**
 * Transcript order: unranked entries keep their arrival positions, ranked ones sort into the
 * remaining slots. Equal ranks tie into arrival order — every sort is stable.
 */
export function sortA2uiTranscriptOrder<T>(
  entries: readonly T[],
  orderOf: (entry: T) => A2uiTranscriptRank | undefined
): T[] {
  const rankOf = (entry: T): A2uiTranscriptRank =>
    orderOf(entry) ?? { space: 0, sequence: 0, index: 0 }
  const ranked = entries.filter((entry) => orderOf(entry) !== undefined)
  ranked.sort((a, b) => compareA2uiTranscriptRanks(rankOf(a), rankOf(b)))
  const ordered: T[] = []
  let next = 0
  for (const entry of entries) {
    if (orderOf(entry) === undefined) {
      ordered.push(entry)
    } else {
      ordered.push(ranked[next++])
    }
  }
  return ordered
}
