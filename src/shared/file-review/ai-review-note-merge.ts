import type { DiffComment, DiffReviewScope } from './diff-comment-types'
import type {
  AiReviewAlsoFlagged,
  AiReviewFinding,
  AiReviewNoteKind,
  AiReviewNoteTag,
  AiReviewSeverity
} from '../ai-review/ai-review-types'
import { AI_REVIEW_HAND_OVER_REVIEWER_LIMIT } from '../ai-review/ai-review-types'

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
  snapshot?: boolean
  origin?: string
  now: number
  makeId: () => string
}

type ReviewNote = DiffComment & { aiReview: AiReviewNoteTag }

export function findingToNote(finding: AiReviewFinding, ctx: AiReviewNoteContext): DiffComment {
  const kind: AiReviewNoteTag['kind'] = ctx.snapshot ? 'snapshot' : undefined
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
      ...(ctx.origin ? { origin: ctx.origin } : {}),
      ...(kind ? { kind } : {})
    }
  }
}

function hasAiReviewTag(note: DiffComment): note is ReviewNote {
  return note.aiReview !== undefined
}

// A sent note, or one the user edited (`updatedAt`), is no longer the reviewer's to replace.
function isOpenReviewNote(note: DiffComment): note is ReviewNote {
  return hasAiReviewTag(note) && note.sentAt === undefined && note.updatedAt === undefined
}

export function aiReviewNoteKind(note: ReviewNote): AiReviewNoteKind {
  return note.aiReview.kind === 'snapshot'
    ? 'snapshot'
    : note.scope === 'branch'
      ? 'branch'
      : 'uncommitted'
}

type LineRange = Pick<DiffComment, 'filePath' | 'startLine' | 'lineNumber'>

function overlaps(a: LineRange, b: LineRange): boolean {
  if (a.filePath !== b.filePath || a.lineNumber === 0 || b.lineNumber === 0) {
    return false
  }
  const aStart = a.startLine ?? a.lineNumber
  const bStart = b.startLine ?? b.lineNumber
  return aStart <= b.lineNumber && bStart <= a.lineNumber
}

/** Joined findings count too, so the order reviewers finish in does not decide what combines. */
function overlapsNote(existing: ReviewNote, note: DiffComment): boolean {
  return (
    overlaps(existing, note) ||
    (existing.aiReview.also ?? []).some(
      ({ startLine, lineNumber }) =>
        lineNumber !== undefined &&
        overlaps({ filePath: existing.filePath, startLine, lineNumber }, note)
    )
  )
}

function strictest(severities: AiReviewSeverity[]): AiReviewSeverity {
  return severities.reduce((worst, next) =>
    SEVERITY_RANK[next] > SEVERITY_RANK[worst] ? next : worst
  )
}

/** The tag with these joined findings, its severity the strictest of its own and theirs. */
export function withAlso(tag: AiReviewNoteTag, also: AiReviewAlsoFlagged[]): AiReviewNoteTag {
  const own = tag.ownSeverity ?? tag.severity
  const severity = strictest([own, ...also.map((entry) => entry.severity)])
  return {
    ...tag,
    severity,
    ownSeverity: severity === own ? undefined : own,
    also: also.length ? also : undefined
  }
}

/** The note handed over to a finding that had joined it, with that finding's own run, origin and lines. */
function promote(
  note: ReviewNote,
  next: AiReviewAlsoFlagged,
  rest: AiReviewAlsoFlagged[]
): ReviewNote {
  // Entries saved before lines were recorded keep the note's anchor.
  const ownLines = next.lineNumber !== undefined
  return {
    ...note,
    startLine: ownLines ? next.startLine : note.startLine,
    lineNumber: next.lineNumber ?? note.lineNumber,
    body: next.body,
    aiReview: withAlso(
      {
        ...note.aiReview,
        runId: next.runId ?? note.aiReview.runId,
        origin: next.runId ? next.origin : note.aiReview.origin,
        reviewerId: next.reviewerId,
        reviewerLabel: next.reviewerLabel,
        severity: next.severity,
        ownSeverity: undefined,
        title: next.title
      },
      rest
    )
  }
}

/** Drops a reviewer from an open note of the same kind; its own note hands over to the first other reviewer on those lines. */
function withoutReviewer(
  note: DiffComment,
  reviewerId: string,
  kind: AiReviewNoteKind,
  takenIds: Set<string>
): DiffComment | null {
  if (!hasAiReviewTag(note) || note.sentAt !== undefined || aiReviewNoteKind(note) !== kind) {
    return note
  }
  const tag = note.aiReview
  const also = (tag.also ?? []).filter((entry) => entry.reviewerId !== reviewerId)
  // A person's edit was of the primary finding; the joined findings stay the reviewers' own.
  if (tag.reviewerId !== reviewerId || note.updatedAt !== undefined) {
    return also.length === (tag.also ?? []).length
      ? note
      : { ...note, aiReview: withAlso(tag, also) }
  }
  const [next, ...rest] = also
  if (!next) {
    return null
  }
  // A new id: a person's edit of the note as it was must not land on another finding's text. The record
  // stays bounded: the chain's first note, a hand-over count, and each reviewer that took it over once.
  const root = tag.handOver?.root ?? note.id
  let count = (tag.handOver?.count ?? 0) + 1
  // Another note may already hold the next id; a successor never takes it over.
  while (takenIds.has(`${root}:${count}`)) {
    count++
  }
  // Reserved so the next hand-over in the same pass picks a different id.
  takenIds.add(`${root}:${count}`)
  const reviewerIds = [
    ...(tag.handOver?.reviewerIds ?? []).filter((id) => id !== next.reviewerId),
    next.reviewerId
  ].slice(-AI_REVIEW_HAND_OVER_REVIEWER_LIMIT)
  const promoted = promote(note, next, rest)
  return {
    ...promoted,
    id: `${root}:${count}`,
    aiReview: { ...promoted.aiReview, handOver: { root, from: note.id, count, reviewerIds } }
  }
}

function alsoEntry(note: ReviewNote): AiReviewAlsoFlagged {
  return {
    reviewerId: note.aiReview.reviewerId,
    reviewerLabel: note.aiReview.reviewerLabel,
    severity: note.aiReview.severity,
    title: note.aiReview.title,
    body: note.body,
    runId: note.aiReview.runId,
    ...(note.aiReview.origin ? { origin: note.aiReview.origin } : {}),
    ...(note.startLine !== undefined ? { startLine: note.startLine } : {}),
    lineNumber: note.lineNumber
  }
}

/** An unsent note without its primary finding: what other reviewers joined, handed over, or nothing. */
export function withoutPrimaryFinding(
  note: DiffComment,
  takenIds: Set<string>
): DiffComment | null {
  if (!hasAiReviewTag(note) || note.sentAt !== undefined) {
    return null
  }
  // A person's edit was of the primary finding; the joined findings it leaves are the reviewers' own.
  const open: ReviewNote = { ...note, updatedAt: undefined }
  return withoutReviewer(open, open.aiReview.reviewerId, aiReviewNoteKind(open), takenIds)
}

/**
 * The note list after one reviewer finished: its earlier open findings of the same kind are replaced, sent
 * ones stay, and a finding on lines another reviewer already flagged joins that note instead of adding a second one.
 */
export function applyReviewerFindings(
  current: readonly DiffComment[],
  reviewerId: string,
  incoming: readonly DiffComment[],
  kind: AiReviewNoteKind
): DiffComment[] {
  const takenIds = new Set(current.map((note) => note.id))
  const result = current.flatMap((note) => {
    const next = withoutReviewer(note, reviewerId, kind, takenIds)
    return next ? [next] : []
  })
  for (const note of incoming) {
    if (!isOpenReviewNote(note)) {
      result.push(note)
      continue
    }
    const index = result.findIndex(
      (existing) =>
        isOpenReviewNote(existing) &&
        existing.aiReview.reviewerId !== reviewerId &&
        aiReviewNoteKind(existing) === aiReviewNoteKind(note) &&
        overlapsNote(existing, note)
    )
    const target = index === -1 ? undefined : result[index]
    if (
      !target ||
      !isOpenReviewNote(target) ||
      (target.aiReview.also ?? []).some((entry) => entry.reviewerId === reviewerId)
    ) {
      result.push(note)
      continue
    }
    result[index] = {
      ...target,
      aiReview: withAlso(target.aiReview, [...(target.aiReview.also ?? []), alsoEntry(note)])
    }
  }
  return result
}

export type AiReviewFindingFilter = { runId?: string; origin?: string; reviewerId?: string }

function matchesFilter(
  entry: { reviewerId: string; runId: string; origin?: string },
  filter: AiReviewFindingFilter
): boolean {
  return (
    (!filter.runId || entry.runId === filter.runId) &&
    (!filter.origin || entry.origin === filter.origin) &&
    (!filter.reviewerId || entry.reviewerId === filter.reviewerId)
  )
}

/**
 * The note as the filter's finding: unchanged when its primary finding matches, led by the first joined
 * finding that matches otherwise, or null when none does, so a caller never reads another run's finding as its own.
 */
export function aiReviewNoteForFilter(
  note: DiffComment,
  filter: AiReviewFindingFilter
): DiffComment | null {
  if (!hasAiReviewTag(note)) {
    return null
  }
  const tag = note.aiReview
  if (matchesFilter(tag, filter)) {
    return note
  }
  const also = tag.also ?? []
  const index = also.findIndex((entry) =>
    matchesFilter(
      {
        reviewerId: entry.reviewerId,
        runId: entry.runId ?? tag.runId,
        origin: entry.runId ? entry.origin : tag.origin
      },
      filter
    )
  )
  if (index === -1) {
    return null
  }
  const primary = { ...alsoEntry(note), severity: tag.ownSeverity ?? tag.severity }
  const rest = [primary, ...also.filter((_, i) => i !== index)]
  return promote(note, also[index], rest)
}
