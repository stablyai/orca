import type { DiffComment } from './diff-comment-types'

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
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : inner
  )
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
