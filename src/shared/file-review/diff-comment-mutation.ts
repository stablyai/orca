import type { DiffComment } from './diff-comment-types'
import { withAlso, withoutPrimaryFinding } from './ai-review-note-merge'
import {
  applyDeliveredSnapshots,
  contributionKey,
  contributionKeys,
  withSentOwnFindingOnly
} from './diff-comment-delivered-hand-over'

export type DiffCommentDeliverySnapshot = Pick<
  DiffComment,
  | 'aiReview'
  | 'body'
  | 'filePath'
  | 'id'
  | 'lineNumber'
  | 'selectedText'
  | 'source'
  | 'startLine'
  | 'updatedAt'
>

// Key order differs once a tag has crossed a schema, so tags compare by sorted keys.
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner
  )
}

/** Mutation-only snapshot; never persisted with workspace metadata. */
export type DiffCommentBaseMutation = {
  diffCommentsBase?: DiffComment[]
  deliveredDiffCommentSnapshots?: readonly DiffCommentDeliverySnapshot[]
  /** Set for writers who do not own the host's notes: each note keeps the review tag it has here. */
  keepStoredReviewTags?: true
}

export function sameNoteText(
  comment: DiffCommentDeliverySnapshot,
  snapshot: DiffCommentDeliverySnapshot
): boolean {
  return (
    comment.id === snapshot.id &&
    comment.body === snapshot.body &&
    // Moving a Markdown document during delivery does not edit its notes.
    (comment.source === 'markdown' || comment.filePath === snapshot.filePath) &&
    comment.lineNumber === snapshot.lineNumber &&
    comment.startLine === snapshot.startLine &&
    comment.selectedText === snapshot.selectedText &&
    comment.source === snapshot.source &&
    comment.updatedAt === snapshot.updatedAt
  )
}

export function matchesDeliveredDiffComment(
  comment: DiffCommentDeliverySnapshot,
  snapshot: DiffCommentDeliverySnapshot
): boolean {
  // The sent text includes the review tag, so a reviewer that joined since makes it another note.
  // Older clients send no tag and keep matching as before.
  return (
    sameNoteText(comment, snapshot) &&
    (snapshot.aiReview === undefined ||
      stableJson(comment.aiReview) === stableJson(snapshot.aiReview))
  )
}

function indexRevisionsById(
  revisions: readonly DiffCommentDeliverySnapshot[]
): Map<string, DiffCommentDeliverySnapshot[]> {
  const byId = new Map<string, DiffCommentDeliverySnapshot[]>()
  for (const revision of revisions) {
    const bucket = byId.get(revision.id)
    if (bucket) {
      bucket.push(revision)
    } else {
      byId.set(revision.id, [revision])
    }
  }
  return byId
}

/** Same answer as `revisions.some(r => matchesDeliveredDiffComment(note, r))`, by id lookup so whole-list scans stay linear. */
export function createDeliveredDiffCommentMatcher(
  revisions: readonly DiffCommentDeliverySnapshot[]
): (note: DiffCommentDeliverySnapshot) => boolean {
  // Built on the first query: callers often pass it to an empty or short-circuiting scan.
  let byId: Map<string, DiffCommentDeliverySnapshot[]> | undefined
  return (note) => {
    byId ??= indexRevisionsById(revisions)
    return (
      byId.get(note.id)?.some((revision) => matchesDeliveredDiffComment(note, revision)) ?? false
    )
  }
}

/** Same answer as `revisions.filter(r => notes.some(n => matchesDeliveredDiffComment(n, r)))`, in one pass over notes. */
export function filterRevisionsStillListed<T extends DiffCommentDeliverySnapshot>(
  revisions: readonly T[],
  notes: readonly DiffCommentDeliverySnapshot[]
): T[] {
  if (revisions.length === 0) {
    return []
  }
  // Why: index the reported side and stop once all are found, so a one-note report doesn't index the whole list.
  const byId = indexRevisionsById(revisions)
  const listed = new Set<DiffCommentDeliverySnapshot>()
  const wanted = new Set(revisions).size
  for (const note of notes) {
    for (const revision of byId.get(note.id) ?? []) {
      if (!listed.has(revision) && matchesDeliveredDiffComment(note, revision)) {
        listed.add(revision)
      }
    }
    if (listed.size === wanted) {
      break
    }
  }
  return revisions.filter((revision) => listed.has(revision))
}

// Both sides changed the note: the writer's changed fields win, fields only another device changed stay.
function mergeNoteFields(
  before: DiffComment,
  current: DiffComment,
  after: DiffComment,
  sent: DiffComment
): DiffComment {
  const merged: DiffComment = { ...current }
  const isNoteKey = (key: string): key is keyof DiffComment => key in before || key in after
  const keys = new Set([...Object.keys(before), ...Object.keys(after)].filter(isNoteKey))
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      copyField(merged, after, key)
    }
  }
  merged.aiReview = withConcurrentContributions(before, current, after, merged.aiReview)
  // A sent mark belongs to the revision that was sent, so the result keeps only a mark for its own text;
  // a writer that left delivery alone keeps another device's mark on the same text.
  const isCurrentText = matchesDeliveredDiffComment(merged, current)
  const sentAt =
    matchesDeliveredDiffComment(merged, sent) && (before.sentAt !== after.sentAt || !isCurrentText)
      ? after.sentAt
      : isCurrentText
        ? current.sentAt
        : undefined
  return { ...merged, sentAt }
}

// A writer replacing the tag keeps the findings another device joined since its base, and drops
// the base findings another device withdrew since; the writer's own additions stay.
function withConcurrentContributions(
  before: DiffComment,
  current: DiffComment,
  after: DiffComment,
  tag: DiffComment['aiReview']
): DiffComment['aiReview'] {
  if (!tag || tag === current.aiReview || !current.aiReview) {
    return tag
  }
  const base = new Set(contributionKeys(before))
  const listed = new Set(contributionKeys(current))
  const known = new Set([...base, ...contributionKeys(after)])
  const joined = (current.aiReview.also ?? []).filter(
    (entry) => !known.has(contributionKey(entry, current))
  )
  // A note holds one finding per reviewer, so a rerun joined on the host replaces the writer's older one.
  const rerun = new Set(joined.map((entry) => entry.reviewerId))
  const also = tag.also ?? []
  const kept = also.filter((entry) => {
    const key = contributionKey(entry, after)
    return !rerun.has(entry.reviewerId) && (listed.has(key) || !base.has(key))
  })
  return joined.length || kept.length < also.length ? withAlso(tag, [...kept, ...joined]) : tag
}

function copyField<K extends keyof DiffComment>(to: DiffComment, from: DiffComment, key: K): void {
  to[key] = from[key]
}

// A kept old note no longer carries a reviewer that a tagged newer note of its chain was handed over to.
function withoutMovedContributions(notes: DiffComment[]): DiffComment[] {
  return notes.map((note) => {
    const tag = note.aiReview
    if (!tag?.also?.length) {
      return note
    }
    const root = tag.handOver?.root ?? note.id
    const count = tag.handOver?.count ?? 0
    const moved = new Set<string>()
    const movedFindings = new Set<string>()
    for (const other of notes) {
      const handOver = other.aiReview?.handOver
      if (handOver?.root === root && handOver.count > count) {
        handOver.reviewerIds.forEach((id) => moved.add(id))
        contributionKeys(other).forEach((key) => movedFindings.add(key))
      }
    }
    const also = tag.also.filter(
      (entry) => !moved.has(entry.reviewerId) && !movedFindings.has(contributionKey(entry, note))
    )
    return also.length === tag.also.length ? note : { ...note, aiReview: withAlso(tag, also) }
  })
}

// Why: a writer's list can predate another device's edits, so apply only what it changed since its base.
export function mergeDiffCommentMutation(
  base: readonly DiffComment[],
  current: readonly DiffComment[],
  requested: readonly DiffComment[],
  // The writer's own list, when the host restored tags on it: its sent marks describe these revisions.
  captured: readonly DiffComment[] = requested
): DiffComment[] {
  const baseById = new Map(base.map((comment) => [comment.id, comment]))
  const requestedById = new Map(requested.map((comment) => [comment.id, comment]))
  const capturedById =
    captured === requested
      ? requestedById
      : new Map(captured.map((comment) => [comment.id, comment]))
  const currentIds = new Set(current.map((comment) => comment.id))
  const takenIds = new Set([...currentIds, ...requestedById.keys()])
  // A successor whose id another writer took meanwhile is not stored, so the note it replaces stays.
  const keptSources = new Set(
    requested.flatMap((comment) => {
      const from = comment.aiReview?.handOver?.from
      return from && currentIds.has(comment.id) && !baseById.has(comment.id) ? [from] : []
    })
  )
  // Sources sent meanwhile: their sent record stays whole, so no successor takes part of it over.
  const sentSources = new Set<string>()
  const retained = current.flatMap((comment) => {
    const before = baseById.get(comment.id)
    if (!before) {
      return [comment]
    }
    const after = requestedById.get(comment.id)
    // A person's edit made after the writer's base is not that writer's to remove or reword,
    // unless the writer is itself a person's edit.
    const editedSinceBase = comment.updatedAt !== before.updatedAt
    if (!after) {
      if (comment.sentAt !== before.sentAt) {
        // A note sent meanwhile was delivered, so a writer that read it unsent does not remove it.
        sentSources.add(comment.id)
        return [comment]
      }
      // A reviewer that joined meanwhile added a finding this writer never saw.
      if (
        editedSinceBase ||
        keptSources.has(comment.id) ||
        (before.aiReview !== undefined &&
          stableJson(comment.aiReview) !== stableJson(before.aiReview))
      ) {
        return [comment]
      }
      // A base without tags (an older phone) showed only the note's own finding: joined ones are handed over.
      const left = before.aiReview === undefined ? withoutPrimaryFinding(comment, takenIds) : null
      return left ? [left] : []
    }
    // Moving a file changes only the path, so the move and another window's edit both stay.
    if (
      after.filePath !== before.filePath &&
      JSON.stringify({ ...before, filePath: after.filePath }) === JSON.stringify(after)
    ) {
      return [{ ...comment, filePath: after.filePath }]
    }
    if (editedSinceBase && after.updatedAt === before.updatedAt && !sameNoteText(after, before)) {
      return [comment]
    }
    const beforeJson = JSON.stringify(before)
    if (beforeJson === JSON.stringify(after)) {
      return [comment]
    }
    return beforeJson === JSON.stringify(comment)
      ? [after]
      : withSentOwnFindingOnly(
          before,
          comment,
          mergeNoteFields(before, comment, after, capturedById.get(comment.id) ?? after),
          takenIds
        )
  })
  // New notes, and a person's edit of a note another writer removed meanwhile: what they typed stays.
  const added = requested.filter((comment) => {
    const from = comment.aiReview?.handOver?.from
    if (currentIds.has(comment.id) || (from !== undefined && sentSources.has(from))) {
      return false
    }
    const before = baseById.get(comment.id)
    return !before || comment.updatedAt !== before.updatedAt
  })
  return withoutMovedContributions([...retained, ...added])
}

function withStoredReviewTags(
  notes: readonly DiffComment[],
  stored: readonly DiffComment[]
): DiffComment[] {
  const tags = new Map(stored.map((note) => [note.id, note.aiReview]))
  return notes.map((note) => {
    const tag = tags.get(note.id)
    if (note.aiReview === tag) {
      return note
    }
    const { aiReview: _claimed, ...rest } = note
    return tag ? { ...rest, aiReview: tag } : rest
  })
}

/** The list a write leaves; with a base, only the writer's edit applies, so a stale writer keeps others' notes. */
export function applyDiffCommentWrite(
  current: readonly DiffComment[] | undefined,
  {
    diffComments,
    diffCommentsBase,
    deliveredDiffCommentSnapshots,
    keepStoredReviewTags
  }: { diffComments?: DiffComment[] } & DiffCommentBaseMutation
): DiffComment[] | undefined {
  // Before the merge, so a successor the merge hands over keeps the tag the host put on it.
  const requested =
    diffComments && keepStoredReviewTags
      ? withStoredReviewTags(diffComments, current ?? [])
      : diffComments
  const merged = requested
    ? diffCommentsBase
      ? mergeDiffCommentMutation(diffCommentsBase, current ?? [], requested, diffComments)
      : requested
    : undefined
  if (deliveredDiffCommentSnapshots) {
    return applyDeliveredSnapshots(merged ?? current ?? [], deliveredDiffCommentSnapshots)
  }
  return merged
}
