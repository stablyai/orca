import type { AiReviewAlsoFlagged, AiReviewNoteTag } from '../ai-review/ai-review-types'
import { withAlso, withoutPrimaryFinding } from '../ai-review/ai-review-note-merge'
import {
  matchesDeliveredDiffComment,
  sameNoteText,
  type DiffCommentDeliverySnapshot
} from './diff-comment-mutation'
import type { DiffComment } from './diff-comment-types'

type Contribution = Pick<AiReviewAlsoFlagged, 'reviewerId' | 'title' | 'body' | 'severity'> &
  Partial<Pick<AiReviewAlsoFlagged, 'runId' | 'startLine' | 'lineNumber'>>

// A reviewer's finding as the sent text showed it, from its own run and lines; an entry saved before
// those were recorded takes them from its note, as a hand-over does.
type ContributionHolder = Pick<DiffComment, 'body' | 'lineNumber' | 'startLine'> & {
  aiReview?: Pick<AiReviewNoteTag, 'runId'>
}

export function contributionKey(entry: Contribution, note: ContributionHolder): string {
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

/** Every finding a note carries: its own and each joined one. */
export function contributionKeys(note: DiffComment): string[] {
  const tag = note.aiReview
  return tag
    ? [primaryContribution(note, tag), ...(tag.also ?? [])].map((entry) =>
        contributionKey(entry, note)
      )
    : []
}

/**
 * Removes from a note the findings a delivered snapshot showed: the joined ones of any snapshot of
 * the same note, the own one only from the same revision or a note handed over later in its chain.
 */
function withoutDeliveredContributions(
  note: DiffComment,
  candidates: readonly DiffCommentDeliverySnapshot[],
  takenIds: ReadonlySet<string>
): DiffComment | null {
  const tag = note.aiReview
  if (!tag || note.sentAt !== undefined) {
    return note
  }
  const delivered = new Set<string>()
  // A person's edit of a later note's primary finding was never sent; its unchanged joined findings were.
  let primarySent = false
  for (const snapshot of candidates) {
    const sent = snapshot.aiReview
    const sameRevision = snapshot.id === note.id && sameNoteText(note, snapshot)
    const laterInChain =
      tag.handOver !== undefined &&
      chainRoot(snapshot) === tag.handOver.root &&
      (sent?.handOver?.count ?? 0) < tag.handOver.count
    if (!sent || !(snapshot.id === note.id || laterInChain)) {
      continue
    }
    sent.also?.forEach((entry) => delivered.add(contributionKey(entry, snapshot)))
    if (sameRevision || laterInChain) {
      delivered.add(contributionKey(primaryContribution(snapshot, sent), snapshot))
      primarySent ||= sameRevision || note.updatedAt === undefined
    }
  }
  if (delivered.size === 0) {
    return note
  }
  const also = (tag.also ?? []).filter((entry) => !delivered.has(contributionKey(entry, note)))
  const left =
    also.length === (tag.also ?? []).length ? note : { ...note, aiReview: withAlso(tag, also) }
  return primarySent && delivered.has(contributionKey(primaryContribution(note, tag), note))
    ? withoutPrimaryFinding(left, takenIds)
    : left
}

function chainRoot(snapshot: DiffCommentDeliverySnapshot): string {
  return snapshot.aiReview?.handOver?.root ?? snapshot.id
}

function groupBy(
  snapshots: readonly DiffCommentDeliverySnapshot[],
  key: (snapshot: DiffCommentDeliverySnapshot) => string
): Map<string, DiffCommentDeliverySnapshot[]> {
  const groups = new Map<string, DiffCommentDeliverySnapshot[]>()
  for (const snapshot of snapshots) {
    const group = groups.get(key(snapshot))
    if (group) {
      group.push(snapshot)
    } else {
      groups.set(key(snapshot), [snapshot])
    }
  }
  return groups
}

/**
 * The delivery cleanup each client and the host apply alike, indexed once so whole lists stay linear:
 * `apply` gives the list once the snapshots leave it, `touches` whether a note would change, `cleaned`
 * what one note becomes.
 */
export function createDeliveredCleanup(snapshots: readonly DiffCommentDeliverySnapshot[]) {
  const byId = groupBy(snapshots, (snapshot) => snapshot.id)
  // Only tagged snapshots can reach a note handed over to another id.
  const byRoot = groupBy(
    snapshots.filter((snapshot) => snapshot.aiReview),
    chainRoot
  )
  const cleaned = (note: DiffComment, takenIds: ReadonlySet<string>): DiffComment | null => {
    const sameId = byId.get(note.id) ?? []
    const exact = sameId.find((snapshot) => matchesDeliveredDiffComment(note, snapshot))
    if (exact) {
      // An older client's snapshot has no tag to tell when others joined, so their findings stay.
      return exact.aiReview === undefined ? withoutPrimaryFinding(note, takenIds) : null
    }
    const root = note.aiReview?.handOver?.root
    const chain = root === undefined ? [] : (byRoot.get(root) ?? [])
    return sameId.length + chain.length === 0
      ? note
      : withoutDeliveredContributions(note, [...sameId, ...chain], takenIds)
  }
  return {
    apply(notes: readonly DiffComment[]): DiffComment[] {
      const takenIds = new Set(notes.map((note) => note.id))
      return notes.flatMap((note) => {
        const left = cleaned(note, takenIds)
        return left ? [left] : []
      })
    },
    touches: (note: DiffComment): boolean => cleaned(note, new Set()) !== note,
    cleaned
  }
}

export function applyDeliveredSnapshots(
  notes: readonly DiffComment[],
  snapshots: readonly DiffCommentDeliverySnapshot[]
): DiffComment[] {
  return createDeliveredCleanup(snapshots).apply(notes)
}

/**
 * A sent mark from a writer without tags (an older phone) covers the note's own finding only: it never
 * showed the joined ones, so they are handed over unsent.
 */
export function withSentOwnFindingOnly(
  before: DiffComment,
  current: DiffComment,
  merged: DiffComment,
  takenIds: ReadonlySet<string>
): DiffComment[] {
  const tag = merged.aiReview
  if (before.aiReview || !tag?.also?.length || current.sentAt !== undefined || !merged.sentAt) {
    return [merged]
  }
  const joined = withoutPrimaryFinding(current, takenIds)
  return [{ ...merged, aiReview: withAlso(tag, []) }, ...(joined ? [joined] : [])]
}
