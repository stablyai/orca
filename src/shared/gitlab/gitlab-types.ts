/** GitLab-specific types re-export through ./types for import compatibility. */
import type { ClassifiedError } from '../errors/classified-error'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type {
  CheckStatus,
  PRConflictSummary,
  ProviderCheckSummary
} from '../github/pull-requests/pull-request-types'
import type { HostedReviewDecision } from '../source-control/hosted-review/hosted-review-contracts'

// Why: flat owner/repo is inadequate — projects nest (`group/subgroup/project`) and self-hosted hosts must travel with the path for URL/glab targeting.
// `subfolder` is the instance's relative URL root: API paths omit it, web URLs need it.
export type GitLabProjectRef = { host: string; path: string; subfolder?: string }

// Retain GitLab-native opened state rather than ambiguously mapping to GitHub open.

export type MRState = 'opened' | 'closed' | 'merged' | 'locked' | 'draft'
export type GitLabIssueState = 'opened' | 'closed'
// Why: glab has no structured `mergeable`; we project `detailed_merge_status`/`has_conflicts` onto GitHub's three-value shape.
export type MRMergeableState = 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'

// Why: field names mirror PRCheckDetail so the rendering layer can share a row component.
export type MRCheckDetail = {
  name: string
  status: 'queued' | 'in_progress' | 'completed'
  conclusion:
    | 'success'
    | 'failure'
    | 'cancelled'
    | 'timed_out'
    | 'neutral'
    | 'skipped'
    | 'pending'
    | null
  url: string | null
}

export type MRInfo = {
  number: number
  title: string
  state: MRState
  url: string
  pipelineStatus: CheckStatus
  updatedAt: string
  mergeable: MRMergeableState
  /** GitLab `detailed_merge_status` (or a short alias) for UI that needs more than MERGEABLE/CONFLICTING/UNKNOWN. */
  mergeStateStatus?: string | null
  /** Full markdown description. Optional — list endpoints omit it; populated on single-MR fetch (`getMR`). */
  description?: string
  /** Author username (GitLab `username`). Optional for the same reason. */
  author?: string | null
  authorAvatarUrl?: string | null
  /** GitLab MR head SHA — pipeline status is keyed off the head commit. */
  headSha?: string
  /** Target branch name for review-created worktree compare-base repair. */
  baseRefName?: string
  conflictSummary?: PRConflictSummary
  /** Project the merge request was read from. */
  projectRef?: GitLabProjectRef
}

// Why: GitLab emoji awards are open-ended, so we carry the raw award name and let the renderer decide.
export type GitLabReaction = {
  name: string
  count: number
}

export type MRComment = {
  id: number
  author: string
  authorAvatarUrl: string
  body: string
  createdAt: string
  url: string
  reactions?: GitLabReaction[]
  /** File path for inline review comments (absent for top-level discussion notes). */
  path?: string
  /** GitLab discussion ID (inline review comments only). Used to resolve/unresolve via `glab api`. */
  threadId?: string
  /** Whether the discussion has been resolved. Only meaningful when threadId is set. */
  isResolved?: boolean
  /** True when the note was placed on an older MR head, so `line` may not match the current code. */
  isOutdated?: boolean
  /** LEFT notes sit on removed lines, so `line` counts old-file lines. Absent for every other note. */
  side?: 'LEFT' | 'RIGHT'
  line?: number
  startLine?: number
  /** True when GitLab marks the author as a bot. Mirrors GitHub PRComment.isBot. */
  isBot?: boolean
  /** True only when the author is the glab account that read the thread; not looked up by Checks polling or desktop detail reads. Mirrors GitHub PRComment.viewerDidAuthor. */
  viewerDidAuthor?: boolean
}

export type GitLabCommentResult = { ok: true; comment: MRComment } | { ok: false; error: string }
export type GitLabDiscussionResolveResult = { ok: true } | { ok: false; error: string }

/** `autoMerge`: GitLab will merge once the pipeline passes; the merge request is still open. */
export type GitLabMergeMRResult = { ok: true; autoMerge?: true } | { ok: false; error: string }

export type GitLabJobTraceResult = { ok: true; trace: string } | { ok: false; error: string }

export type GitLabRetryJobResult =
  | { ok: true; job?: GitLabPipelineJob }
  | { ok: false; error: string }

export type GitLabIssueInfo = {
  number: number
  title: string
  state: GitLabIssueState
  url: string
  labels: string[]
  /** ISO 8601 timestamp. Optional — single-issue fetches may omit it. */
  updatedAt?: string
  /** Full markdown description. Optional — list endpoints omit it; populated on single-issue fetch (`getIssue`). */
  description?: string
  /** Author username — populated on single-issue fetch. */
  author?: string | null
  authorAvatarUrl?: string | null
}

export type GitLabViewer = {
  username: string
  email: string | null
}

export type GitLabAuthDiagnostic = {
  glabAvailable: boolean
  authenticated: boolean
  hosts: string[]
  activeHost: string | null
  envTokenInProcess: 'GITLAB_TOKEN' | 'GLAB_TOKEN' | null
  error: string | null
}

export type GitLabRateLimitBucket = {
  limit: number
  remaining: number
  resetAt: number | null
}

export type GitLabRateLimitSnapshot = {
  rest: GitLabRateLimitBucket | null
  host: string | null
  fetchedAt: number
}

export type GetGitLabRateLimitResult =
  | { ok: true; snapshot: GitLabRateLimitSnapshot }
  | { ok: false; error: string }

export type GitLabAssignableUser = {
  id?: number
  username: string
  name: string | null
  avatarUrl: string
  state?: string | null
}

export type GitLabMRApprovalRule = {
  id: number
  name: string
  approvalsRequired: number
  approved: boolean
}

export type GitLabMRApprovalState = {
  approvalsRequired: number | null
  approvalsLeft: number | null
  approvedBy: GitLabAssignableUser[]
  rules: GitLabMRApprovalRule[]
}

export type GitLabMRReviewersUpdateResult =
  | { ok: true; reviewers: GitLabAssignableUser[] }
  | { ok: false; error: string }

export type GitLabWorkItem = {
  id: string
  type: 'issue' | 'mr'
  number: number
  title: string
  state: 'opened' | 'closed' | 'merged' | 'locked' | 'draft'
  url: string
  labels: string[]
  updatedAt: string
  author: string | null
  branchName?: string
  baseRefName?: string
  /** True when an MR's source branch lives in a fork. Fork MRs are disabled in v1 — resolving a fork head from the source branch alone isn't safe. */
  isCrossRepository?: boolean
  /** Stamped by the renderer so cross-project views can attribute rows. Mirrors GitHubWorkItem.repoId. */
  repoId: string
  /** Why: mirrors GitHubWorkItem.repoHostId; the renderer stamps the host whose row returned it,
   *  so a twin's item resolves its own row (`getWorkItemRepo`), never the other host's. */
  repoHostId?: ExecutionHostId
  /** Exact GitLab project that produced this row — mutations/details use it instead of re-resolving the repo preference. */
  projectRef?: GitLabProjectRef
  checksSummary?: ProviderCheckSummary
  mergeable?: MRMergeableState
  reviewDecision?: HostedReviewDecision
  reviewerCount?: number
}

export type GitLabMRFile = {
  path: string
  oldPath?: string
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged'
  additions: number
  deletions: number
  /** GitLab marks files above its diff size limit as binary; we skip content fetches for these. */
  isBinary: boolean
  /** GitLab's own flags; isBinary also covers an empty diff such as a pure rename. */
  binary?: true
  tooLarge?: true
  diff?: string
}

/** One MR file's text at the merge base and at head, shaped like GitHubPRFileContents. */
export type GitLabMRFileContents = {
  original: string
  modified: string
  originalIsBinary: boolean
  modifiedIsBinary: boolean
  originalTooLarge?: boolean
  modifiedTooLarge?: boolean
}

export type GitLabMRInlineCommentInput = {
  body: string
  path: string
  oldPath?: string
  line: number
  oldLine?: number
  baseSha: string
  startSha: string
  headSha: string
}

// Reserve pinned alongside recents, matching GitHub settings without another migration for a future picker.
export type GitLabProjectSettings = {
  pinned: { host: string; path: string }[]
  recent: { host: string; path: string; lastOpenedAt: string }[]
}

// Why: only the four Todo target types Orca renders meaningfully; others (e.g. DesignManagement::Design) fall back to a generic "open URL".
export type GitLabTodoTargetType = 'MergeRequest' | 'Issue' | 'Commit' | 'Note'

export type GitLabTodo = {
  id: number
  /** Free-form GitLab action name, e.g. 'assigned', 'mentioned', 'build_failed', 'review_requested'. */
  actionName: string
  targetType: GitLabTodoTargetType | (string & {})
  /** iid for MR/Issue targets; absent for Commit/Note targets where the identifier is a SHA or note ID. */
  targetIid: number | null
  targetTitle: string
  targetUrl: string
  /** Project path (`group/subgroup/project`). Empty for targets that aren't project-scoped. */
  projectPath: string
  /** Empty when the todo was system-generated (e.g. build_failed). */
  authorUsername: string
  authorAvatarUrl: string
  /** ISO timestamp from GitLab. */
  updatedAt: string
  /** v1 only fetches 'pending'; 'done' is on the type for future filter support. */
  state: 'pending' | 'done'
}

// Why: per-job pipeline status for the dialog's Pipeline tab. Mirrors PRCheckDetail so the rendering component is reusable.
export type GitLabPipelineJob = {
  id: number
  pipelineId?: number
  /** Project that owns the job; absent means the MR project. */
  projectRef?: GitLabProjectRef
  name: string
  /** GitLab stage name, e.g. 'build' / 'test' / 'deploy'. */
  stage: string
  /** Raw GitLab job status — 'success' / 'failed' / 'running' / 'pending' / 'canceled' / 'skipped' / 'manual' / 'created' / 'preparing'. */
  status: string
  allowFailure?: boolean
  webUrl: string
  /** Duration in seconds. null when the job hasn't finished. */
  duration: number | null
  /** Provider ISO times; absent from older Orca servers and from jobs that haven't started. */
  startedAt?: string
  finishedAt?: string
}

// The MR's own pipeline; its status is the pipeline verdict even when its job list is partial or empty.
export type GitLabPipeline = {
  id: number
  status: string
  /** Pipeline-level verdict, settled by the MR status rule from the same reply. */
  checkStatus?: CheckStatus
  webUrl?: string | null
  /** Commit and ref the pipeline ran on; absent from older Orca servers. */
  sha?: string
  ref?: string
  startedAt?: string
  finishedAt?: string
}

// Flatten discussions into the work-item details comment list.
export type GitLabWorkItemDetails = {
  /** repoId is stamped by the renderer's caller — the main process doesn't know Orca's Repo.id. */
  item: Omit<GitLabWorkItem, 'repoId'>
  body: string
  comments: MRComment[]
  /** MR-only head/base SHAs used for per-file content retrieval. */
  headSha?: string
  baseSha?: string
  startSha?: string
  files?: GitLabMRFile[]
  pipeline?: GitLabPipeline
  /** MR-only — populated when the MR's head_pipeline exists. */
  pipelineJobs?: GitLabPipelineJob[]
  /** MR-only reviewers and approval status. */
  reviewers?: GitLabAssignableUser[]
  approvalState?: GitLabMRApprovalState
  participants?: GitLabAssignableUser[]
  /** Issue-only — usernames of current assignees. */
  assignees?: string[]
}

export type GitLabIssueUpdate = {
  state?: 'opened' | 'closed'
  title?: string
  /** Body edits use the REST issue endpoint (not `glab issue update`) so mobile can save the markdown description. */
  body?: string
  addLabels?: string[]
  removeLabels?: string[]
  addAssignees?: string[]
  removeAssignees?: string[]
}

export type GitLabMRUpdate = {
  title?: string
  body?: string
  addLabels?: string[]
  removeLabels?: string[]
  readyForReview?: true
}

// Why: GitLab-native MR list filter replacing GitHub's search-DSL; 'all' maps to no state filter.
export type MRListState = 'opened' | 'merged' | 'closed' | 'all'

/** Narrows an MR list to the signed-in user's part in each MR; absent means everyone's. */
export type GitLabMRInvolvement = 'authored' | 'reviewing'

// Why: totalCount / totalPages come from X-Total / X-Total-Pages headers via `glab api -i`.
export type GitLabPagedResult<T> = {
  items: T[]
  page: number
  perPage: number
  totalCount: number
  totalPages: number
  error?: ClassifiedError
}

export type ListMergeRequestsResult = GitLabPagedResult<GitLabWorkItem>
