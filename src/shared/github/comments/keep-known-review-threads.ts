import type { PRComment } from './comment-types'

/** GitHub's REST fallback has no thread state, so its review comments keep what was last known. */
export function keepKnownReviewThreads(
  comments: PRComment[],
  known: readonly PRComment[]
): PRComment[] {
  const inThread = new Map(known.filter((c) => c.threadId).map((c) => [c.id, c]))
  return comments.map((comment) => {
    const last = comment.path && !comment.threadId ? inThread.get(comment.id) : undefined
    return last ? { ...last, body: comment.body, bodyImageUrls: comment.bodyImageUrls } : comment
  })
}
