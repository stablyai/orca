import type { GitHubRepositoryIdentity } from '../repositories/repository-identity'

export type GitHubReactionContent =
  | '+1'
  | '-1'
  | 'laugh'
  | 'confused'
  | 'heart'
  | 'hooray'
  | 'rocket'
  | 'eyes'

export type GitHubReaction = {
  content: GitHubReactionContent
  count: number
  viewerHasReacted?: boolean
}

export type PRComment = {
  id: number
  author: string
  authorAvatarUrl: string
  body: string
  /** Transient display sources from the same body fetch; never submit or persist these URLs. */
  bodyImageUrls?: Record<string, string>
  createdAt: string
  url: string
  reactions?: GitHubReaction[]
  /** GraphQL node ID for GitHub comments that support reaction mutations. */
  reactionSubjectId?: string
  /** File path for inline review comments (absent for top-level conversation comments). */
  path?: string
  /** Inline review thread’s GraphQL ID, used to resolve/unresolve it; absent for conversation comments. */
  threadId?: string
  /** Whether the review thread is resolved or, without a threadId, the comment is hidden on GitHub. */
  isResolved?: boolean
  /** Why GitHub hides this comment, as its `minimizedReason`; absent when visible and from older hosts. */
  hiddenReason?: string
  /** True when later pushes left the thread behind, so `line` may not match the current code. */
  isOutdated?: boolean
  /** LEFT threads sit on removed lines, so line and startLine count old-file lines. Absent from older hosts and when the provider reports no side. */
  side?: 'LEFT' | 'RIGHT'
  /** End line of the review annotation (1-based). */
  line?: number
  /** Start line of the review annotation range (1-based). Absent for single-line comments. */
  startLine?: number
  /** Removed lines the range covers directly above `startLine`; absent when none and from older hosts. */
  removedLinesBeforeStart?: number
  /** A thread root's last diff lines, ending on `line`; absent from older hosts and non-GitHub sources. */
  diffHunk?: string
  /** Separate so older phones cannot number an old-file hunk as new-file code. */
  originalDiffHunk?: string
  /** Provider-reported bot identity beats login heuristics (qodo/coderabbit use varied names). Absent when non-GitHub gh fallbacks cannot report it. */
  isBot?: boolean
  /** True only when the gh account that read the thread wrote it (GraphQL's flag, or its login on REST reads); absent from older hosts. */
  viewerDidAuthor?: boolean
}

export type GitHubIssueTimelineTarget = {
  type: 'issue' | 'pr'
  number: number
  title: string
  url: string
  repository?: string
}

export type GitHubIssueTimelineItem = {
  id: string
  event:
    | 'assigned'
    | 'unassigned'
    | 'mentioned'
    | 'cross-referenced'
    | 'closed'
    | 'reopened'
    | 'moved_columns_in_project'
  actor: string
  actorAvatarUrl: string
  createdAt: string
  assignee?: string
  source?: GitHubIssueTimelineTarget
  closer?: GitHubIssueTimelineTarget
  stateReason?: string | null
  previousColumnName?: string | null
  columnName?: string | null
  projectName?: string | null
}

export type GitHubCommentResult = { ok: true; comment: PRComment } | { ok: false; error: string }

export type GitHubPRReviewCommentInput = {
  repoPath: string
  prRepo?: GitHubRepositoryIdentity | null
  prNumber: number
  commitId: string
  path: string
  line: number
  startLine?: number
  body: string
}
