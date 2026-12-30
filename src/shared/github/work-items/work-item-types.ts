import type { ClassifiedError } from '../../errors/classified-error'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import {
  GITHUB_ISSUE_CLOSE_REASONS,
  type GitHubIssueCloseReason
} from '../../work-items/issue-mutation-types'
import type { PRCheckDetail } from '../checks/check-types'
import type { GitHubIssueTimelineItem, PRComment } from '../comments/comment-types'
import type {
  CheckStatus,
  GitHubAssignableUser,
  GitHubPRFile,
  GitHubPRMergeMethodSettings,
  GitHubPRReviewSummary,
  PRMergeableState,
  PRReviewDecision,
  ProviderCheckSummary
} from '../pull-requests/pull-request-types'
import type { GitHubPRViewerReview } from '../pull-requests/pr-review-submission'
import type {
  GitHubRepositoryIdentity as GitHubOwnerRepo,
  GitHubRepositoryIdentity
} from '../repositories/repository-identity'

export const GITHUB_ISSUE_STATE_REASONS = [...GITHUB_ISSUE_CLOSE_REASONS, 'reopened'] as const
export type GitHubIssueStateReason = (typeof GITHUB_ISSUE_STATE_REASONS)[number]

export function getClosedIssueReason(
  item: Pick<GitHubWorkItem, 'type' | 'state' | 'stateReason'>
): GitHubIssueCloseReason | undefined {
  if (item.type !== 'issue' || item.state !== 'closed') {
    return undefined
  }
  return GITHUB_ISSUE_CLOSE_REASONS.find((reason) => reason === item.stateReason)
}

export type GitHubWorkItem = {
  id: string
  type: 'issue' | 'pr'
  number: number
  title: string
  state: 'open' | 'closed' | 'merged' | 'draft'
  /** Issue-only; older hosts omit it. */
  stateReason?: GitHubIssueStateReason | null
  url: string
  labels: string[]
  /** 6-digit hex color per label name; absent on older hosts or uncolored labels. */
  labelColors?: Record<string, string>
  updatedAt: string
  /** Cross-repo lists merge on it; older hosts omit it. */
  createdAt?: string
  author: string | null
  // Use API avatars for GHE logins absent on github.com (#8784). gh-pr-view omits them; UI falls back through login URL to initials.
  authorAvatarUrl?: string
  branchName?: string
  baseRefName?: string
  // Head SHA enables cached check-run requests instead of per-row gh pr checks.
  headSha?: string
  prRepo?: GitHubRepositoryIdentity
  /** GHES API host that read this issue when its web URL may name another host. */
  apiHost?: string
  additions?: number
  deletions?: number
  changedFiles?: number
  /** Issue-only; older hosts omit it. */
  commentCount?: number
  /** Issue-only; open blocking dependencies, omitted when none or the host lacks the summary. */
  openBlockerCount?: number
  reviewDecision?: PRReviewDecision | null
  reviewRequests?: GitHubAssignableUser[]
  /** Team reviewers have no login, so reviewRequests omits them. */
  hasTeamReviewRequests?: boolean
  /** Requested teams as `org/slug`; users stay in reviewRequests. */
  reviewTeamRequests?: string[]
  /** List reads set it when someone else's PR requests one of the viewer's teams on its host. */
  viewerTeamReviewRequested?: boolean
  /** Logins whose latest review still requests changes; absent when the read did not include reviews. */
  changesRequestedBy?: string[]
  latestReviews?: GitHubPRReviewSummary[]
  assignees?: GitHubAssignableUser[]
  checksStatus?: CheckStatus
  checksSummary?: ProviderCheckSummary
  mergeable?: PRMergeableState
  autoMergeEnabled?: boolean
  autoMergeAllowed?: boolean | null
  mergeQueueRequired?: boolean | null
  /** False only when GitHub reports the viewer lacks write access to the PR's repository. */
  viewerCanMerge?: boolean | null
  mergeMethodSettings?: GitHubPRMergeMethodSettings
  mergeStateStatus?: string | null
  maintainerCanModify?: boolean
  // Fork heads use refs/pull/<N>/head for creation and a separate push target in resolvePrBase.
  isCrossRepository?: boolean
  /** Renderer fetches/optimistic stubs stamp origin repo for cross-repo pills and open-in-browser routing. */
  repoId: string
  /** Repo ids can repeat across hosts; stamp the producing host so actions cannot target a same-id twin. */
  repoHostId?: ExecutionHostId
  /** The search was this item's number or link, so it stays first whatever its age. */
  namedBySearch?: boolean
}

export type GitHubWorkItemDetails = {
  // Main lacks Orca Repo.id; renderer stamps it when storing details.
  item: Omit<GitHubWorkItem, 'repoId'>
  body: string
  /** True when the description could not be read, so `body` is not known to be empty. */
  bodyUnavailable?: boolean
  /** Set with `bodyUnavailable` when the comments were still read; false when some of a PR's were not. */
  commentsLoaded?: boolean
  bodyImageUrls?: Record<string, string>
  comments: PRComment[]
  /** Issue-only provider activity such as assignment, references, project moves, and state changes. */
  timelineItems?: GitHubIssueTimelineItem[]
  /** Only set for PRs. Head/base SHAs used by the Files tab to fetch per-file content. */
  headSha?: string
  baseSha?: string
  /** GraphQL node ID required by GitHub's file-viewed mutations. Only set for PRs. */
  pullRequestId?: string
  /** PRs only; absent when GitHub or an older host didn't say. */
  viewerReview?: GitHubPRViewerReview
  checks?: PRCheckDetail[]
  files?: GitHubPRFile[]
  /** Only set for PRs. True when the file fetch failed (rate limit, auth,
   *  unresolved remote) rather than the PR genuinely having no changed files. */
  filesUnavailable?: boolean
  participants?: GitHubAssignableUser[]
  /** Logins of current assignees. Only set for issues. */
  assignees?: string[]
}

/** Piggyback issue/PR sources on Tasks refresh to avoid another IPC round trip. Per-source failures preserve successful items;
 * render items alongside error banners (e.g. private upstream 403), never discard the other side’s success. */
export type ListWorkItemsResult<T> = {
  items: T[]
  sources: {
    /** Affirmative other-forge identity; absent on unresolved or legacy results. */
    ineligible?: true
    issues: GitHubOwnerRepo | null
    prs: GitHubOwnerRepo | null
    /** Raw origin independent of preferences; compare candidates without inferring from effective PR source.
     * Absent from older hosts' results: unavailable evidence, distinct from a present unresolved `null`. */
    originCandidate?: GitHubOwnerRepo | null
    /** Raw upstream independent of preferences; selector visibility/tooltips need it even when effective issues source is origin. */
    upstreamCandidate?: GitHubOwnerRepo | null
  }
  errors?: {
    issues?: ClassifiedError
    prs?: ClassifiedError
  }
  /** Present only when requested upstream was missing and origin was used; renderer shows a once-per-session toast.
   * Optional literal true preserves legacy consumers and forbids erroneous explicit false writes. */
  issueSourceFellBack?: true
}

export const GITHUB_WORK_ITEMS_BATCH_MAX = 4

export type ListWorkItemsBatchEntry<T> = {
  items: T[]
  errors?: ListWorkItemsResult<T>['errors']
  /** Set when this query threw while a sibling query in the same batch succeeded. */
  error?: string
}

/** Multiple queries against one repo in one RPC, sharing remote resolution and one operation slot. */
export type ListWorkItemsBatchResult<T> = {
  results: ListWorkItemsBatchEntry<T>[]
  sources: ListWorkItemsResult<T>['sources']
  issueSourceFellBack?: true
}
