import type { HostedReviewCreationEligibility } from '../hosted-review/hosted-review-contracts'
import type { GitUpstreamStatus } from '../../git/status/git-status-types'
import type { PRState } from '../../github/pull-requests/pull-request-types'

export type SourceControlPrimaryActionKind =
  | 'commit'
  | 'stage'
  | 'push'
  | 'pull'
  | 'sync'
  | 'publish'
  | 'create_pr_intent'
  | 'create_pr'

export type SourceControlRemoteOpKind =
  | 'push'
  | 'force_push'
  | 'pull'
  | 'sync'
  | 'fetch'
  | 'fast_forward'
  | 'publish'
  | 'rebase'

export type SourceControlPrimaryActionTitleIntent =
  | 'commit_in_progress'
  | 'force_push_in_progress'
  | 'action_in_progress'
  | 'remote_operation_in_progress'
  | 'remote_operation_blocks_commit'
  | 'resolve_conflicts_before_commit'
  | 'prepare_review'
  | 'commit_staged_changes'
  | 'enter_commit_message'
  | 'stage_all_changes'
  | 'stage_file_to_commit'
  | 'checkout_branch_before_publish'
  | 'checking_review_status'
  | 'review_already_merged'
  | 'publish_branch'
  | 'push_linked_review'
  | 'linked_review_target_unavailable'
  | 'force_push_with_lease'
  | 'force_push_replaces'
  | 'sync_counts'
  | 'pull_count'
  | 'push_count'
  | 'create_review'
  | 'nothing_to_commit_up_to_date'
  | 'nothing_to_commit'
  | 'checking_review_creation'

export type SourceControlPrimaryActionDecision = {
  kind: SourceControlPrimaryActionKind
  disabled: boolean
  labelIntent: SourceControlPrimaryActionKind | 'force_push'
  titleIntent: SourceControlPrimaryActionTitleIntent
  count?: number
  ahead?: number
  behind?: number
  upstreamName?: string
  requiresForceWithLease?: boolean
}

export type SourceControlCommitAreaPrimaryActionDecision = Omit<
  SourceControlPrimaryActionDecision,
  'kind' | 'labelIntent' | 'titleIntent'
> & {
  kind: Exclude<SourceControlPrimaryActionKind, 'create_pr_intent' | 'create_pr'>
  labelIntent: Exclude<
    SourceControlPrimaryActionDecision['labelIntent'],
    'create_pr_intent' | 'create_pr'
  >
  // nothing_to_commit and force_push_replaces need inputs only the desktop panel sets.
  titleIntent: Exclude<
    SourceControlPrimaryActionTitleIntent,
    | 'prepare_review'
    | 'create_review'
    | 'checking_review_creation'
    | 'nothing_to_commit'
    | 'force_push_replaces'
  >
}

export type SourceControlPrimaryActionDecisionInputs = {
  stagedCount: number
  hasUnstagedChanges: boolean
  hasStageableChanges: boolean
  hasPartiallyStagedChanges: boolean
  hasMessage: boolean
  hasUnresolvedConflicts: boolean
  isCommitting: boolean
  isRemoteOperationActive: boolean
  upstreamStatus: GitUpstreamStatus | undefined
  prState?: PRState | null
  isPRStateLoading?: boolean
  inFlightRemoteOpKind?: SourceControlRemoteOpKind | null
  hostedReviewCreation?: HostedReviewCreationEligibility | null
  branchCommitsAhead?: number
  hasCurrentBranch?: boolean
  // False only before a repository's first commit, when there is nothing to push or publish.
  hasCommits?: boolean
  canPushLinkedReviewWithoutUpstream?: boolean
  isPrIntentInFlight?: boolean
  isHostedReviewCreationLoading?: boolean
  // Orca rebased this branch: hide Pull/Sync faces; never promotes a force path.
  suppressPullAfterRebase?: boolean
  // Desktop only: whitespace-twin divergence where Sync stops; Force Push only after Orca's own rebase.
  divergedTwinsNextStep?: DivergedTwinsNextStep
}

export type DivergedTwinsNextStep = 'pull' | 'force_push'
