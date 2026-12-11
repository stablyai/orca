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
  /** Whether the review thread has been resolved. Only meaningful when threadId is set. */
  isResolved?: boolean
  /** True when GitHub no longer maps the thread to the current diff. */
  isOutdated?: boolean
  /** LEFT threads sit on removed lines, so line and startLine count old-file lines. Absent from older hosts and non-GitHub sources. */
  side?: 'LEFT' | 'RIGHT'
  /** End line of the review annotation (1-based). */
  line?: number
  /** Start line of the review annotation range (1-based). Absent for single-line comments. */
  startLine?: number
  /** A thread root's last diff lines, ending on `line`; absent from older hosts and non-GitHub sources. */
  diffHunk?: string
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

export const GITHUB_PR_REVIEW_EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const
export type GitHubPRReviewEvent = (typeof GITHUB_PR_REVIEW_EVENTS)[number]

/** Most pending line comments one submitted review may carry. */
export const GITHUB_PR_REVIEW_MAX_COMMENTS = 200

export type GitHubPRReviewDraftComment = {
  path: string
  line: number
  startLine?: number
  body: string
}

export type GitHubPRReviewSubmitInput = {
  repoPath: string
  prRepo?: GitHubRepositoryIdentity | null
  prNumber: number
  commitId: string
  event: GitHubPRReviewEvent
  body: string
  comments: GitHubPRReviewDraftComment[]
}

export type GitHubPRReviewSubmitResult =
  | {
      ok: true
      reviewId: number
      url: string
      /** The review was one already pending on GitHub, so it also carried those drafts. */
      includedGitHubDrafts?: true
    }
  | { ok: false; error: string }

/** Null when the review is valid; otherwise why GitHub would refuse it. */
export function getPRReviewSubmitProblem(input: {
  event: GitHubPRReviewEvent
  body: string
  commentCount: number
}): 'bodyRequired' | 'emptyReview' | 'tooManyComments' | null {
  if (input.commentCount > GITHUB_PR_REVIEW_MAX_COMMENTS) {
    return 'tooManyComments'
  }
  const hasBody = input.body.trim().length > 0
  if (input.event === 'REQUEST_CHANGES' && !hasBody) {
    return 'bodyRequired'
  }
  if (input.event === 'COMMENT' && !hasBody && input.commentCount === 0) {
    return 'emptyReview'
  }
  return null
}
