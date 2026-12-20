import type { AiReviewAlsoFlagged, AiReviewNoteTag } from '../ai-review/ai-review-types'
import { withAlso, withoutPrimaryFinding } from '../ai-review/ai-review-note-merge'
import type { DiffCommentDeliverySnapshot } from './diff-comment-mutation'
import type { DiffComment } from './diff-comment-types'

type Contribution = Pick<AiReviewAlsoFlagged, 'reviewerId' | 'title' | 'body' | 'severity'> &
  Partial<Pick<AiReviewAlsoFlagged, 'runId' | 'startLine' | 'lineNumber'>>

// A reviewer's finding as the sent text showed it, from its own run and lines; an entry saved before
// those were recorded takes them from its note, as a hand-over does.
type ContributionHolder = Pick<DiffComment, 'body' | 'lineNumber' | 'startLine'> & {
  aiReview?: Pick<AiReviewNoteTag, 'runId'>
}

function contributionKey(entry: Contribution, note: ContributionHolder): string {
  const lineNumber = entry.lineNumber ?? note.lineNumber
  const startLine = entry.lineNumber !== undefined ? entry.startLine : note.startLine
  return JSON.stringify([
    entry.reviewerId,
    entry.runId ?? note.aiReview?.runId,
    startLine === lineNumber ? undefined : startLine,
    lineNumber,
    entry.severity,
    entry.title,
    entry.body
  ])
}

// The note's own finding: its severity before others' joined findings raised it.
function primaryContribution(note: ContributionHolder, tag: AiReviewNoteTag): Contribution {
  return {
    ...tag,
    severity: tag.ownSeverity ?? tag.severity,
    body: note.body,
    startLine: note.startLine,
    lineNumber: note.lineNumber
  }
}

/**
 * A note handed over after a delivered note was captured still holds findings that were sent with it;
 * those leave as the delivered note would have. Only tagged snapshots of the same chain count.
 */
export function withoutDeliveredContributions(
  note: DiffComment,
  snapshots: readonly DiffCommentDeliverySnapshot[],
  takenIds: ReadonlySet<string>
): DiffComment | null {
  const tag = note.aiReview
  if (!tag?.handOver || note.updatedAt !== undefined || note.sentAt !== undefined) {
    return note
  }
  const delivered = new Set<string>()
  for (const snapshot of snapshots) {
    const sent = snapshot.aiReview
    if (
      sent &&
      (sent.handOver?.root ?? snapshot.id) === tag.handOver.root &&
      (sent.handOver?.count ?? 0) < tag.handOver.count
    ) {
      delivered.add(contributionKey(primaryContribution(snapshot, sent), snapshot))
      sent.also?.forEach((entry) => delivered.add(contributionKey(entry, snapshot)))
    }
  }
  const also = (tag.also ?? []).filter((entry) => !delivered.has(contributionKey(entry, note)))
  const left =
    also.length === (tag.also ?? []).length ? note : { ...note, aiReview: withAlso(tag, also) }
  return delivered.has(contributionKey(primaryContribution(note, tag), note))
    ? withoutPrimaryFinding(left, takenIds)
    : left
}
