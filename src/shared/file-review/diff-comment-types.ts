import type { AiReviewNoteTag } from '../ai-review/ai-review-types'

// Persist line review notes on WorktreeMeta for existing orca-data.json storage and later agent handoff.
export type DiffCommentSource = 'diff' | 'markdown'
export type DiffReviewScope = 'unstaged' | 'staged' | 'branch'

export type MobileDiffReviewFileState = {
  key: string
  filePath: string
  oldPath?: string
  scope: DiffReviewScope
  lastOpenedAt?: number
  lastSeenDiffIdentity?: string
  reviewedAt?: number
  reviewDiffIdentity?: string
}

export type MobileDiffReviewState = {
  version: 1
  updatedAt?: number
  completedAt?: number
  files: Record<string, MobileDiffReviewFileState>
}

/** Request-only marker for a Viewed change sent with the legacy full snapshot. */
export type MobileDiffReviewMutation = {
  mobileDiffReviewFileKey?: string
}

export type DiffComment = {
  id: string
  worktreeId: string
  filePath: string
  /** Undefined means a legacy diff note. */
  source?: DiffCommentSource
  /** Text the note was left on: the exact markdown selection, or an excerpt of the noted code. */
  selectedText?: string
  /** Inclusive range start. Must be <= lineNumber when present. */
  startLine?: number
  lineNumber: number
  /** Set on markdown notes; lines of older ones may count the rich editor's serialized text. */
  countsFileLines?: boolean
  body: string
  createdAt: number
  updatedAt?: number
  /** Set after the note has been handed to an agent. Edits clear it. */
  sentAt?: number
  scope?: DiffReviewScope
  oldPath?: string
  diffIdentity?: string
  /** Set on a finding from an AI review pass: who flagged it, how severe, and its one-line title. */
  aiReview?: AiReviewNoteTag
  unstagedDiffContentId?: string
  // Reserved for future "comments on the original side" — always 'modified' in v1.
  side: 'modified'
}
