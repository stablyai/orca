// The transcript order a pending-update queue replays in: virtualization and stream completion
// mount rows out of sequence, the transcript does not. The rank is the message's canonical
// journal position — sequence first, then the index within its lifecycle batch — because
// crash recovery can backdate a timestamp a later sequence already carries. A message whose
// host omits the position falls back to its timestamp, and a missing rank holds its arrival
// slot while the ranked ones sort into the remaining positions: a pairwise tie on undefined
// would make the order non-transitive and reverse the ranked entries around a hole.
import type { AgentJournalPosition } from '../../agent-session/journal/agent-session-journal-types'

export type A2uiTranscriptRank = { sequence: number; index: number }

/** The row's canonical transcript order, when its message carries one. */
export function a2uiTranscriptRankOf(message: {
  journalPosition?: AgentJournalPosition
  timestamp?: number | null
}): A2uiTranscriptRank | undefined {
  const position = message.journalPosition
  if (position !== undefined) {
    return { sequence: position.sequence, index: position.index }
  }
  return message.timestamp == null ? undefined : { sequence: message.timestamp, index: 0 }
}

export function compareA2uiTranscriptRanks(
  left: A2uiTranscriptRank,
  right: A2uiTranscriptRank
): number {
  return left.sequence - right.sequence || left.index - right.index
}

/**
 * Transcript order: unranked entries keep their arrival positions, ranked ones sort into the
 * remaining slots. Equal ranks tie into arrival order — every sort is stable.
 */
export function sortA2uiTranscriptOrder<T>(
  entries: readonly T[],
  orderOf: (entry: T) => A2uiTranscriptRank | undefined
): T[] {
  const rankOf = (entry: T): A2uiTranscriptRank => orderOf(entry) ?? { sequence: 0, index: 0 }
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
