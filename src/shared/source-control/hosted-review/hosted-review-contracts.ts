import type { GitLabProjectRef } from '../../gitlab/gitlab-types'
import type { StackedReviewFailureReason } from './stacked-hosted-review-failure-copy'
import type {
  CheckStatus,
  PRConflictSummary,
  PRMergeableState,
  PRReviewDecision,
  ProviderCheckSummary
} from '../../github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '../../github/repositories/repository-identity'
import type { Repo } from '../../repository/repo-types'

export type HostedReviewProvider =
  | 'github'
  | 'gitlab'
  | 'bitbucket'
  | 'azure-devops'
  | 'gitea'
  | 'unsupported'

export type HostedReviewState = 'open' | 'closed' | 'merged' | 'draft'

// Bitbucket Cloud has no draft API; offering the toggle would publish live or fail.
export function hostedReviewProviderSupportsDraft(provider: string): boolean {
  return provider !== 'bitbucket'
}

/** A linked review is identified by a positive integer PR/MR number. */
export function isPositiveHostedReviewNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

export type HostedReviewInfo = {
  provider: HostedReviewProvider
  number: number
  title: string
  state: HostedReviewState
  url: string
  status: CheckStatus
  checksSummary?: ProviderCheckSummary
  updatedAt: string
  mergeable: PRMergeableState
  reviewDecision?: PRReviewDecision | null
  autoMergeEnabled?: boolean
  autoMergeAllowed?: boolean | null
  mergeQueueRequired?: boolean | null
  mergeStateStatus?: string | null
  headSha?: string
  /** GitHub repository that owns the PR; absent on older runtimes and other providers. */
  githubRepository?: GitHubRepositoryIdentity
  /** GitLab project the merge request was read from; absent on older runtimes and other providers. */
  gitlabProject?: GitLabProjectRef
  // Mirror PRInfo containment proof so merged-review cache checks retain confirmed worktree heads.
  confirmedContainedHeadOid?: string
  /** Target branch name for review-created worktree compare-base repair. */
  baseRefName?: string
  conflictSummary?: PRConflictSummary
}

export type HostedReviewForBranchArgs = {
  taskFolderWorktreeId?: string
  force?: boolean
  /** Only a manual click invalidates pre-click work; force also serves automatic polling. */
  userRefresh?: boolean
  repoPath: string
  repoId?: string
  admissionTier?: 'interactive' | 'status' | 'background'
  /** Desktop IPC-only owner guard; runtime RPC callers omit this field. */
  repoOwnerExecutionHostId?: string
  branch: string
  linkedGitHubPR?: number | null
  fallbackGitHubPR?: number | null
  linkedGitLabMR?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  // The worktree's checked-out HEAD oid (GitHub merged-at-head visibility).
  currentHeadOid?: string | null
  /** Only selected-worktree surfaces set active: O(1) checks refresh per minute; O(N) lists refresh more slowly within the shared API budget (#11532). */
  active?: boolean
  /** Desktop IPC only: an explicit Refresh, which may start a stopped WSL distro. */
  wakeWslDistro?: boolean
  /** Ask for a HostedReviewForBranchOutcome; older hosts drop it and answer with the bare review. */
  reportReadOutcome?: boolean
}

/** 'provider' only when this caller's own request started the provider read the host stored as current; cache hits, joined lookups and last-good fallbacks are 'cached'. */
export type HostedReviewForBranchOutcome = {
  review: HostedReviewInfo | null
  readOutcome: 'provider' | 'cached'
}

/** Client-side classification of a branch reply: 'legacy' means an older host dropped reportReadOutcome and answered bare. */
export type HostedReviewForBranchReadOutcome = 'provider' | 'cached' | 'legacy'

export type HostedReviewForBranchReply = HostedReviewInfo | null | HostedReviewForBranchOutcome

export function cachedHostedReviewOutcome(
  review: HostedReviewInfo | null
): HostedReviewForBranchOutcome {
  return { review, readOutcome: 'cached' }
}

/** Callers that asked for it learn whether a provider read the host stored as current answered them. */
export function hostedReviewForBranchReply(
  read: HostedReviewForBranchOutcome,
  reportReadOutcome: boolean | undefined
): HostedReviewForBranchReply {
  return reportReadOutcome === true ? read : read.review
}

/** An older host drops reportReadOutcome and answers bare; keep that distinct from an explicit cached reply. */
export function hostedReviewForBranchOutcome(reply: HostedReviewForBranchReply): {
  review: HostedReviewInfo | null
  readOutcome: HostedReviewForBranchReadOutcome
} {
  return reply !== null && 'readOutcome' in reply ? reply : { review: reply, readOutcome: 'legacy' }
}

export type HostedReviewSummary = {
  number?: number
  url: string
}

export type CreateHostedReviewInput = {
  provider: HostedReviewProvider
  base: string
  head?: string
  title: string
  body?: string
  draft?: boolean
  worktreePath?: string
  useTemplate?: boolean
  /** GitHub `owner/repo` the caller showed, empty if unconfirmed; absent means origin. */
  targetRepo?: string
}

export type CreateHostedReviewArgs = CreateHostedReviewInput & {
  repoPath: string
  repoId?: string
  connectionId?: string | null
}

export type CreateStackedHostedReviewInput = CreateHostedReviewInput

export type CreateStackedHostedReviewArgs = CreateStackedHostedReviewInput & {
  repoPath: string
  repoId?: string
  connectionId?: string | null
}

export type CreateHostedReviewErrorCode =
  | 'auth_required'
  | 'unsupported_provider'
  | 'already_exists'
  | 'validation'
  | 'timeout'
  | 'unknown_completion'
  | 'push_failed'
  | 'unknown'

/** An Orca-authored create failure that clients can show in their own language. */
export type CreateHostedReviewFailureReason =
  | NonNullable<HostedReviewCreationBlockedReason>
  | 'branch_changed'
  | 'branch_status_unverified'
  | 'review_lookup_unavailable'
  | 'provider_not_supported'
  | 'same_base_branch'
  /** Bitbucket, Azure DevOps and Gitea need a base branch, head branch and title. */
  | 'base_head_title_required'
  /** GitHub and GitLab need a base branch and title. */
  | 'base_and_title_required'
  | 'rejected'
  | 'repository_not_found'
  | 'target_unconfirmed'
  | 'target_permission'
  | 'create_failed'
  | 'creation_unconfirmed'
  | StackedReviewFailureReason

export type CreateHostedReviewResult =
  /** `head`: the branch name on the server, without the owner. Set only when a local rename left it behind. */
  | { ok: true; number: number; url: string; head?: string }
  | {
      ok: false
      code: CreateHostedReviewErrorCode
      /** English text for mobile, older clients and logs. */
      error: string
      /** Absent from older hosts; clients then show `error`. */
      reason?: CreateHostedReviewFailureReason
      /** The base named by `base_not_on_remote`, or `owner/repo:branch` by `target_permission`. */
      base?: string
      existingReview?: HostedReviewSummary
      head?: string
    }

export type CreateStackedHostedReviewResult =
  | {
      ok: true
      number: number
      url: string
      stackNumber: number
      parentReview: HostedReviewSummary
    }
  | {
      ok: false
      code: CreateHostedReviewErrorCode
      error: string
      /** Plain create-step reason or a stacked `stack_*` reason; absent from older hosts. */
      reason?: CreateHostedReviewFailureReason
      base?: string
      /** The current branch named by `stack_head_ambiguous`. */
      head?: string
      createdReview?: HostedReviewSummary
    }

export type HostedReviewCreationBlockedReason =
  | 'dirty'
  | 'detached_head'
  | 'default_branch'
  | 'no_upstream'
  | 'needs_push'
  | 'needs_sync'
  | 'auth_required'
  | 'fork_head_unsupported'
  | 'unsupported_provider'
  | 'existing_review'
  // Reject local-only stack bases before submission so unresolvable remote refs get actionable copy.
  | 'base_not_on_remote'
  | null

type HostedReviewCreationNextAction =
  | 'commit'
  | 'publish'
  | 'push'
  | 'sync'
  | 'authenticate'
  | 'open_existing_review'
  | null

/** Only accepted provider lookups yield found/not_found. Unavailable marks skipped/swallowed lookups and cannot prove no review exists. */
export type HostedReviewLookupOutcome = 'found' | 'not_found' | 'unavailable'

export type HostedReviewCreationEligibility = {
  provider: HostedReviewProvider
  review: HostedReviewSummary | null
  canCreate: boolean
  blockedReason: HostedReviewCreationBlockedReason
  nextAction: HostedReviewCreationNextAction
  /** Hosts before v1.4.147 omit it. */
  reviewLookupOutcome?: HostedReviewLookupOutcome
  defaultBaseRef?: string | null
  head?: string | null
  title?: string | null
  body?: string | null
  /** The project's choices on the execution host. Null inherits the paired desktop's setting. */
  projectDefaults?: { draft: boolean | null; useTemplate: boolean | null }
  /** Present only when the executing host supports GitHub stack creation. */
  stackedCreationSupported?: boolean
  /** Present unless GitHub confirmed origin is no fork; a null parent means it gave no clear answer. */
  fork?: { origin: string; remote: string; parent: string | null }
}

type Fork = HostedReviewCreationEligibility['fork']
type SourceChoice = Pick<Repo, 'issueSourcePreference'>

/** The `targetRepo` to show and send. */
export function pullRequestTargetRepo(fork: Fork, repo: SourceChoice): string | undefined {
  return fork && (repo.issueSourcePreference === 'origin' ? fork.origin : (fork.parent ?? ''))
}

/** Then equal head and base names are two branches: the fork's `main` can go to the parent's. */
export const opensInForkParent = (fork: Fork, repo: SourceChoice): boolean =>
  Boolean(fork?.parent && repo.issueSourcePreference !== 'origin')

export type HostedReviewCreationEligibilityArgs = {
  repoPath: string
  repoId?: string
  repoOwnerExecutionHostId?: string
  worktreePath?: string
  connectionId?: string | null
  branch: string
  base?: string | null
  hasUncommittedChanges?: boolean
  hasUpstream?: boolean
  ahead?: number
  behind?: number
  linkedGitHubPR?: number | null
  fallbackGitHubPR?: number | null
  linkedGitLabMR?: number | null
  linkedBitbucketPR?: number | null
  linkedAzureDevOpsPR?: number | null
  linkedGiteaPR?: number | null
  /** Worktree HEAD; a merged review whose head differs is not the branch's review. */
  currentHeadOid?: string | null
  /** The user's Create PR: it may start the repo's stopped WSL distro. */
  wakeWslDistro?: boolean
  /** The caller sends `targetRepo` on create; without it a fork's default branch stays refused. */
  sendsTargetRepo?: boolean
  /** Paired clients can request project defaults and the review template together. */
  includeTemplate?: boolean
}

export type HostedReviewDecision = 'approved' | 'changes_requested' | 'review_required' | null
