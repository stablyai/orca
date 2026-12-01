import type { DiffComment, DiffReviewScope } from '../file-review/diff-comment-types'
import type {
  AiReviewAlsoFlagged,
  AiReviewFinding,
  AiReviewNoteTag,
  AiReviewSeverity
} from './ai-review-types'

const SEVERITY_RANK: Record<AiReviewSeverity, number> = {
  blocker: 3,
  'should-fix': 2,
  nit: 1,
  note: 0
}

export type AiReviewNoteContext = {
  worktreeId: string
  runId: string
  reviewerId: string
  reviewerLabel: string
  scope?: DiffReviewScope
  origin?: string
  now: number
  makeId: () => string
}

export function findingToNote(finding: AiReviewFinding, ctx: AiReviewNoteContext): DiffComment {
  return {
    id: ctx.makeId(),
    worktreeId: ctx.worktreeId,
    filePath: finding.filePath,
    source: 'diff',
    ...(finding.startLine !== undefined ? { startLine: finding.startLine } : {}),
    lineNumber: finding.lineNumber,
    body: finding.body,
    createdAt: ctx.now,
    ...(ctx.scope ? { scope: ctx.scope } : {}),
    side: 'modified',
    aiReview: {
      runId: ctx.runId,
      reviewerId: ctx.reviewerId,
      reviewerLabel: ctx.reviewerLabel,
      severity: finding.severity,
      title: finding.title,
      ...(ctx.origin ? { origin: ctx.origin } : {})
    }
  }
}

function isOpenReviewNote(note: DiffComment): note is DiffComment & { aiReview: AiReviewNoteTag } {
  return note.aiReview !== undefined && note.sentAt === undefined
}

function overlaps(a: DiffComment, b: DiffComment): boolean {
  if (a.filePath !== b.filePath || a.lineNumber === 0 || b.lineNumber === 0) {
    return false
  }
  const aStart = a.startLine ?? a.lineNumber
  const bStart = b.startLine ?? b.lineNumber
  return aStart <= b.lineNumber && bStart <= a.lineNumber
}

function stricter(a: AiReviewSeverity, b: AiReviewSeverity): AiReviewSeverity {
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a
}

/** Drops a reviewer from an open note: its own note hands over to the first other reviewer that flagged the same lines. */
function withoutReviewer(
  note: DiffComment,
  reviewerId: string,
  scope: DiffReviewScope | undefined
): DiffComment | null {
  // A branch review and an uncommitted review describe different diffs; each replaces only its own kind.
  if (!isOpenReviewNote(note) || (note.scope === 'branch') !== (scope === 'branch')) {
    return note
  }
  const tag = note.aiReview
  const also = (tag.also ?? []).filter((entry) => entry.reviewerId !== reviewerId)
  if (tag.reviewerId !== reviewerId) {
    return also.length === (tag.also ?? []).length
      ? note
      : { ...note, aiReview: { ...tag, ...(also.length ? { also } : { also: undefined }) } }
  }
  const [next, ...rest] = also
  if (!next) {
    return null
  }
  return {
    ...note,
    body: next.body,
    aiReview: {
      ...tag,
      reviewerId: next.reviewerId,
      reviewerLabel: next.reviewerLabel,
      severity: rest.reduce((worst, entry) => stricter(worst, entry.severity), next.severity),
      title: next.title,
      ...(rest.length ? { also: rest } : { also: undefined })
    }
  }
}

function alsoEntry(note: DiffComment & { aiReview: AiReviewNoteTag }): AiReviewAlsoFlagged {
  return {
    reviewerId: note.aiReview.reviewerId,
    reviewerLabel: note.aiReview.reviewerLabel,
    severity: note.aiReview.severity,
    title: note.aiReview.title,
    body: note.body
  }
}

/**
 * The note list after one reviewer finished: its earlier open findings are replaced, sent ones stay,
 * and a finding on lines another reviewer already flagged joins that note instead of adding a second one.
 */
export function applyReviewerFindings(
  current: readonly DiffComment[],
  reviewerId: string,
  incoming: readonly DiffComment[],
  scope: DiffReviewScope | undefined
): DiffComment[] {
  const kept = current.flatMap((note) => {
    const next = withoutReviewer(note, reviewerId, scope)
    return next ? [next] : []
  })
  const result = [...kept]
  for (const note of incoming) {
    if (!isOpenReviewNote(note)) {
      result.push(note)
      continue
    }
    const index = result.findIndex(
      (existing) =>
        isOpenReviewNote(existing) &&
        existing.aiReview.reviewerId !== reviewerId &&
        existing.scope === note.scope &&
        overlaps(existing, note)
    )
    const target = index === -1 ? undefined : result[index]
    if (!target || !isOpenReviewNote(target)) {
      result.push(note)
      continue
    }
    const tag = target.aiReview
    if ((tag.also ?? []).some((entry) => entry.reviewerId === reviewerId)) {
      result.push(note)
      continue
    }
    result[index] = {
      ...target,
      aiReview: {
        ...tag,
        severity: stricter(tag.severity, note.aiReview.severity),
        also: [...(tag.also ?? []), alsoEntry(note)]
      }
    }
  }
  return result
}

export function aiReviewSeverityRank(severity: AiReviewSeverity): number {
  return SEVERITY_RANK[severity]
}
