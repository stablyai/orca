import { getProviderChecksOutcome } from '../../../source-control/checks/provider-check-summary'
import type { CheckStatus, ProviderCheckSummary } from '../pull-request-types'
import {
  canShowGitHubPRAutoMergeControl,
  type GitHubPRAutoMergeAvailabilityInput
} from './pull-request-auto-merge-availability'

export type GitHubPRMergeStateInput = GitHubPRAutoMergeAvailabilityInput & {
  checksStatus?: CheckStatus
  checksSummary?: ProviderCheckSummary
  viewerCanMerge?: boolean | null
  /** The provider does not report mergeability, so UNKNOWN means "not reported" rather than "still computing". */
  mergeableUnreported?: boolean
}

export type GitHubPRMergeStateKind =
  | 'merged'
  | 'closed'
  | 'draft'
  | 'review_required'
  | 'changes_requested'
  | 'conflicts'
  | 'merge_queue'
  | 'merge_queue_auto_merge_on'
  | 'merge_status_unavailable'
  | 'behind'
  | 'blocked'
  | 'mergeable_checks_failed'
  | 'mergeable_checks_pending'
  | 'mergeable_checks_passed'
  | 'mergeable'
  | 'checks_passed'
  | 'checking'

export type GitHubPRAutoMergeActionIntent =
  | 'disable_auto_merge'
  | 'merge_when_ready'
  | 'enable_auto_merge'

export type GitHubPRMergeStateDecision = {
  kind: GitHubPRMergeStateKind
  directMergeAvailable: boolean
  autoMergeAction: GitHubPRAutoMergeActionIntent | null
  /** The PR state allows a merge or auto-merge, but the viewer lacks write access. */
  viewerMergeDenied: boolean
}

function checksState(item: GitHubPRMergeStateInput): CheckStatus | 'none' | undefined {
  if (item.checksSummary) {
    const outcome = item.checksStatus
      ? getProviderChecksOutcome(item.checksSummary, item.checksStatus)
      : getProviderChecksOutcome(item.checksSummary)
    return outcome === 'cancelled' ? 'failure' : outcome
  }
  return item.checksStatus
}

function hasFullMergeMetadata(item: GitHubPRMergeStateInput): boolean {
  return item.mergeable !== undefined || item.mergeStateStatus !== undefined
}

function resolveAutoMergeAction(
  item: GitHubPRMergeStateInput
): GitHubPRAutoMergeActionIntent | null {
  if (!canShowGitHubPRAutoMergeControl(item)) {
    return null
  }
  if (item.autoMergeEnabled === true) {
    return 'disable_auto_merge'
  }
  if (item.mergeQueueRequired === true) {
    return 'merge_when_ready'
  }
  return 'enable_auto_merge'
}

function resolveMergeStateKind(item: GitHubPRMergeStateInput): GitHubPRMergeStateKind {
  if (item.state === 'merged') {
    return 'merged'
  }
  if (item.state === 'closed') {
    return 'closed'
  }
  if (item.state === 'draft') {
    return 'draft'
  }
  if (item.reviewDecision === 'REVIEW_REQUIRED') {
    return 'review_required'
  }
  if (item.reviewDecision === 'CHANGES_REQUESTED') {
    return 'changes_requested'
  }
  if (item.mergeable === 'CONFLICTING' || item.mergeStateStatus === 'DIRTY') {
    return 'conflicts'
  }
  if (item.mergeQueueRequired === true) {
    return item.autoMergeEnabled ? 'merge_queue_auto_merge_on' : 'merge_queue'
  }
  const checkState = checksState(item)
  if (!hasFullMergeMetadata(item)) {
    // Missing metadata can coexist with green checks; main-process preflight remains the merge authority.
    return checkState === 'success' ? 'checks_passed' : 'merge_status_unavailable'
  }
  if (item.mergeStateStatus === 'BEHIND') {
    return 'behind'
  }
  if (item.mergeStateStatus === 'BLOCKED') {
    return 'blocked'
  }
  if (
    item.mergeable === 'MERGEABLE' ||
    item.mergeStateStatus === 'CLEAN' ||
    item.mergeStateStatus === 'UNSTABLE' ||
    item.mergeStateStatus === 'HAS_HOOKS'
  ) {
    if (checkState === 'failure') {
      return 'mergeable_checks_failed'
    }
    if (checkState === 'pending') {
      return 'mergeable_checks_pending'
    }
    return checkState === 'success' ? 'mergeable_checks_passed' : 'mergeable'
  }
  // GitHub's UNKNOWN means it is still computing; only providers that never report keep the checks fallback.
  return item.mergeableUnreported && checkState === 'success' ? 'checks_passed' : 'checking'
}

/** GitHub is still computing this open PR's mergeability, so a short re-read can resolve it. */
export function isGitHubMergeabilityComputing(item: GitHubPRMergeStateInput): boolean {
  return item.mergeableUnreported !== true && resolveMergeStateKind(item) === 'checking'
}

const DIRECT_MERGE_KINDS: ReadonlySet<GitHubPRMergeStateKind> = new Set([
  'mergeable_checks_failed',
  'mergeable_checks_pending',
  'mergeable_checks_passed',
  'mergeable',
  'checks_passed'
])

export function resolveGitHubPRMergeState(
  item: GitHubPRMergeStateInput
): GitHubPRMergeStateDecision {
  const kind = resolveMergeStateKind(item)
  const stateAllowsDirectMerge = DIRECT_MERGE_KINDS.has(kind)
  const autoMergeAction = resolveAutoMergeAction(item)
  // Only a known lack of write access blocks; unknown permission leaves GitHub's answer to the merge itself.
  const viewerCannotMerge = item.viewerCanMerge === false
  const autoMergeDenied =
    viewerCannotMerge && autoMergeAction !== null && autoMergeAction !== 'disable_auto_merge'
  return {
    kind,
    directMergeAvailable: stateAllowsDirectMerge && !viewerCannotMerge,
    autoMergeAction: autoMergeDenied ? null : autoMergeAction,
    viewerMergeDenied: viewerCannotMerge && (stateAllowsDirectMerge || autoMergeDenied)
  }
}

export type HostedReviewMergeTone = 'neutral' | 'success' | 'warning' | 'danger'

/** A merge state as a chip shows it: failed checks that were only cancelled read as Cancelled. */
export type GitHubPRMergeChipKind = GitHubPRMergeStateKind | 'checks_cancelled'

const GITHUB_PR_MERGE_CHIP_TONES: Record<GitHubPRMergeChipKind, HostedReviewMergeTone> = {
  merged: 'neutral',
  closed: 'danger',
  draft: 'neutral',
  review_required: 'warning',
  changes_requested: 'danger',
  conflicts: 'danger',
  merge_queue: 'warning',
  merge_queue_auto_merge_on: 'warning',
  merge_status_unavailable: 'neutral',
  behind: 'warning',
  blocked: 'danger',
  mergeable_checks_failed: 'danger',
  checks_cancelled: 'neutral',
  mergeable_checks_pending: 'warning',
  mergeable_checks_passed: 'success',
  mergeable: 'success',
  checks_passed: 'success',
  checking: 'neutral'
}

export function getGitHubPRMergeChip(
  kind: GitHubPRMergeStateKind,
  item: GitHubPRMergeStateInput
): { kind: GitHubPRMergeChipKind; tone: HostedReviewMergeTone } {
  const chipKind =
    kind === 'mergeable_checks_failed' &&
    getProviderChecksOutcome(item.checksSummary, item.checksStatus) === 'cancelled'
      ? 'checks_cancelled'
      : kind
  return { kind: chipKind, tone: GITHUB_PR_MERGE_CHIP_TONES[chipKind] }
}
