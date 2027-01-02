import { shouldForcePushWithLeaseForUpstream } from '../../git/remotes/git-upstream-status'
import { supportsHostedReviewCreation } from '../hosted-review/hosted-review-creation-providers'
import { resolveCreateReviewIntentEligibility } from './source-control-create-review-intent'
import { resolveSourceControlPrimaryActionDuringRemoteOp } from './source-control-primary-action-in-flight'
import type {
  SourceControlCommitAreaPrimaryActionDecision,
  SourceControlPrimaryActionDecision,
  SourceControlPrimaryActionDecisionInputs
} from './source-control-primary-action-decision-types'
import { resolveUnpublishedSourceControlPrimaryAction } from './source-control-primary-unpublished-action'

function resolveSourceControlPrimaryActionDecision(
  inputs: SourceControlPrimaryActionDecisionInputs
): SourceControlPrimaryActionDecision {
  const {
    hasUnstagedChanges,
    hasUnresolvedConflicts,
    isCommitting,
    isRemoteOperationActive,
    upstreamStatus,
    prState,
    isPRStateLoading,
    hostedReviewCreation,
    hasCurrentBranch = true,
    canPushLinkedReviewWithoutUpstream = false,
    isPrIntentInFlight = false,
    isHostedReviewCreationLoading = false
  } = inputs

  if (isPrIntentInFlight) {
    return {
      kind: 'create_pr_intent',
      labelIntent: 'create_pr',
      titleIntent: 'prepare_review',
      disabled: true
    }
  }

  if (isCommitting) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'commit_in_progress',
      disabled: true
    }
  }

  if (isRemoteOperationActive) {
    return resolveSourceControlPrimaryActionDuringRemoteOp(
      inputs,
      resolveSourceControlPrimaryActionDecision
    )
  }

  if (hasUnresolvedConflicts) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'resolve_conflicts_before_commit',
      disabled: true
    }
  }

  if (
    isHostedReviewCreationLoading &&
    hostedReviewCreation &&
    shouldOfferCreateReviewLoadingAction(hostedReviewCreation)
  ) {
    return {
      kind: 'create_pr',
      labelIntent: 'create_pr',
      titleIntent: 'checking_review_creation',
      disabled: true
    }
  }

  const createPrIntent = resolveCreatePrIntentDecision(inputs)
  if (createPrIntent) {
    return createPrIntent
  }

  const localChangesAction = resolveLocalChangesAction(inputs)
  if (localChangesAction) {
    return localChangesAction
  }

  if (!upstreamStatus) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'stage_file_to_commit',
      disabled: true
    }
  }

  if (!upstreamStatus.hasUpstream) {
    const unpublishedAction = resolveUnpublishedSourceControlPrimaryAction({
      hasCommits: inputs.hasCommits,
      hasCurrentBranch,
      isPRStateLoading,
      prState
    })

    if (unpublishedAction.kind === 'publish') {
      const linkedReviewAction = resolveLinkedReviewSourceControlPrimaryAction({
        hasOpenHostedReview: prState === 'open' || prState === 'draft',
        canPushLinkedReviewWithoutUpstream
      })
      if (linkedReviewAction) {
        return linkedReviewAction
      }
    }

    return unpublishedAction
  }

  // After an Orca rebase the remote holds old copies; Sync or Pull would merge them back.
  const pullSuppressed = inputs.suppressPullAfterRebase === true
  const publishedBranchAction = resolvePublishedBranchAction(inputs, upstreamStatus, pullSuppressed)
  if (publishedBranchAction) {
    return publishedBranchAction
  }

  if (hostedReviewCreation?.canCreate) {
    return {
      kind: 'create_pr',
      labelIntent: 'create_pr',
      titleIntent: 'create_review',
      disabled: false
    }
  }

  return {
    kind: 'commit',
    labelIntent: 'commit',
    titleIntent: hasUnstagedChanges
      ? 'stage_file_to_commit'
      : pullSuppressed
        ? 'nothing_to_commit'
        : 'nothing_to_commit_up_to_date',
    disabled: true
  }
}

/** Commit or stage, while the work tree holds something to commit. */
function resolveLocalChangesAction(
  inputs: SourceControlPrimaryActionDecisionInputs
): SourceControlPrimaryActionDecision | null {
  const hasStaged = inputs.stagedCount > 0

  if (hasStaged && inputs.hasMessage) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'commit_staged_changes',
      disabled: false
    }
  }

  if (hasStaged && !inputs.hasMessage) {
    return {
      kind: 'commit',
      labelIntent: 'commit',
      titleIntent: 'enter_commit_message',
      disabled: true
    }
  }

  if (!hasStaged && inputs.hasStageableChanges) {
    return {
      kind: 'stage',
      labelIntent: 'stage',
      titleIntent: 'stage_all_changes',
      disabled: false
    }
  }

  return null
}

/** Push, pull or sync with the published branch; null when level, or when only a pull is left and that is unsafe. */
function resolvePublishedBranchAction(
  inputs: SourceControlPrimaryActionDecisionInputs,
  upstreamStatus: NonNullable<SourceControlPrimaryActionDecisionInputs['upstreamStatus']>,
  pullSuppressed: boolean
): SourceControlPrimaryActionDecision | null {
  if (upstreamStatus.ahead > 0 && upstreamStatus.behind > 0) {
    if (shouldForcePushWithLeaseForUpstream(upstreamStatus)) {
      return {
        kind: 'push',
        labelIntent: 'force_push',
        titleIntent: 'force_push_with_lease',
        disabled: false,
        count: inputs.branchCommitsAhead,
        upstreamName: upstreamStatus.upstreamName,
        requiresForceWithLease: true
      }
    }
    // Sync stops on whitespace twins: Pull merges both; Force Push only after Orca's own rebase.
    if (inputs.divergedTwinsNextStep === 'force_push') {
      return {
        kind: 'push',
        labelIntent: 'force_push',
        titleIntent: 'force_push_replaces',
        disabled: false,
        ahead: upstreamStatus.ahead,
        behind: upstreamStatus.behind,
        upstreamName: upstreamStatus.upstreamName,
        requiresForceWithLease: true
      }
    }
    if (inputs.divergedTwinsNextStep === 'pull') {
      const count = upstreamStatus.behind
      return {
        kind: 'pull',
        labelIntent: 'pull',
        titleIntent: 'pull_count',
        disabled: false,
        count
      }
    }
    if (!pullSuppressed) {
      return {
        kind: 'sync',
        labelIntent: 'sync',
        titleIntent: 'sync_counts',
        disabled: false,
        ahead: upstreamStatus.ahead,
        behind: upstreamStatus.behind
      }
    }
  } else if (upstreamStatus.behind > 0) {
    if (!pullSuppressed) {
      return {
        kind: 'pull',
        labelIntent: 'pull',
        titleIntent: 'pull_count',
        disabled: false,
        count: upstreamStatus.behind
      }
    }
  } else if (upstreamStatus.ahead > 0) {
    return {
      kind: 'push',
      labelIntent: 'push',
      titleIntent: 'push_count',
      disabled: false,
      count: upstreamStatus.ahead
    }
  }
  return null
}

function shouldOfferCreateReviewLoadingAction(
  hostedReviewCreation: SourceControlPrimaryActionDecisionInputs['hostedReviewCreation']
): boolean {
  if (!supportsHostedReviewCreation(hostedReviewCreation?.provider)) {
    return false
  }
  return (
    hostedReviewCreation.blockedReason !== 'existing_review' &&
    hostedReviewCreation.blockedReason !== 'unsupported_provider'
  )
}

export function resolveSourceControlCommitAreaPrimaryActionDecision(
  inputs: SourceControlPrimaryActionDecisionInputs
): SourceControlCommitAreaPrimaryActionDecision {
  // Review chrome must not replace the existing commit/mobile local or remote action.
  return resolveSourceControlPrimaryActionDecision({
    ...inputs,
    hostedReviewCreation: null,
    isPrIntentInFlight: false
  }) as SourceControlCommitAreaPrimaryActionDecision
}

/** Desktop commit area: once nothing is left to commit, push or pull, the next step is opening the review. */
export function resolveSourceControlDesktopCommitAreaPrimaryActionDecision(
  inputs: SourceControlPrimaryActionDecisionInputs
): SourceControlPrimaryActionDecision {
  const decision = resolveSourceControlCommitAreaPrimaryActionDecision(inputs)
  if (
    decision.titleIntent === 'nothing_to_commit_up_to_date' &&
    inputs.hostedReviewCreation?.canCreate === true &&
    !inputs.isPrIntentInFlight
  ) {
    return {
      kind: 'create_pr',
      labelIntent: 'create_pr',
      titleIntent: 'create_review',
      disabled: false
    }
  }
  return decision
}

function resolveCreatePrIntentDecision(
  inputs: SourceControlPrimaryActionDecisionInputs
): SourceControlPrimaryActionDecision | null {
  const createPrIntent = resolveCreateReviewIntentEligibility({
    stagedCount: inputs.stagedCount,
    hasStageableChanges: inputs.hasStageableChanges,
    hasMessage: inputs.hasMessage,
    hasUnresolvedConflicts: inputs.hasUnresolvedConflicts,
    upstreamStatus: inputs.upstreamStatus,
    hostedReviewCreation: inputs.hostedReviewCreation,
    branchCommitsAhead: inputs.branchCommitsAhead,
    hasCurrentBranch: inputs.hasCurrentBranch
  })
  if (!createPrIntent.eligible) {
    return null
  }
  return {
    kind: 'create_pr_intent',
    labelIntent: 'create_pr',
    titleIntent: 'prepare_review',
    disabled: false
  }
}

function resolveLinkedReviewSourceControlPrimaryAction(args: {
  hasOpenHostedReview: boolean
  canPushLinkedReviewWithoutUpstream: boolean
}): SourceControlPrimaryActionDecision | null {
  if (!args.hasOpenHostedReview) {
    return null
  }
  if (args.canPushLinkedReviewWithoutUpstream) {
    return {
      kind: 'push',
      labelIntent: 'push',
      titleIntent: 'push_linked_review',
      disabled: false
    }
  }
  return {
    kind: 'commit',
    labelIntent: 'commit',
    titleIntent: 'linked_review_target_unavailable',
    disabled: true
  }
}
