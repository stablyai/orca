// Share commit blockers across Commit, Commit & Push, and Commit & Sync so disabled reasons agree.

import {
  COMMIT_MESSAGE_REQUIRED_REASON,
  type CommitDisabledReason
} from '../decisions/source-control-commit-eligibility'
import type { DropdownItem } from './source-control-dropdown-item-types'
import type { DropdownActionContext } from './source-control-dropdown-action-context'

// Desktop localizes these strings; other clients pass their own copy.
export type CommitDropdownCopy = {
  commit: string
  commitStagedChanges: string
  commitPush: string
  commitForcePush: string
  commitSync: string
  checkingBranchStatus: string
  checkingPrStatus: string
  prAlreadyMerged: string
  checkOutBranchToPush: string
  linkedReviewTargetUnavailable: string
  publishBranchFirstToPush: string
  commitAndForcePush: string
  commitAndTryPush: string
  commitAndPush: string
  checkOutBranchToSync: string
  publishBranchFirstToSync: string
  useCommitAndForcePush: string
  commitThenPullPush: string
  // Eligibility compares the English reasons, so copy translates them only for display.
  commitDisabledReason: (reason: CommitDisabledReason) => string
  commitDisabledStatus: (reason: CommitDisabledReason) => string
  statusNotPublished: string
  statusNoBranch: string
}

function englishCommitDisabledStatus(reason: CommitDisabledReason): string {
  switch (reason) {
    case 'Resolve conflicts before committing':
      return 'Conflicts'
    case 'Stage at least one file to commit':
      return 'Nothing staged'
    case COMMIT_MESSAGE_REQUIRED_REASON:
      return 'Needs message'
  }
}

const ENGLISH_COMMIT_DROPDOWN_COPY: CommitDropdownCopy = {
  commit: 'Commit',
  commitStagedChanges: 'Commit staged changes',
  commitPush: 'Commit & Push',
  commitForcePush: 'Commit & Force Push',
  commitSync: 'Commit & Sync',
  checkingBranchStatus: 'Checking branch status…',
  checkingPrStatus: 'Checking PR status…',
  prAlreadyMerged: 'PR is already merged',
  checkOutBranchToPush: 'Check out a branch before pushing commits',
  linkedReviewTargetUnavailable: 'Linked review branch target is unavailable',
  publishBranchFirstToPush: 'Publish the branch first to push commits',
  commitAndForcePush: 'Commit staged changes and force push with lease',
  commitAndTryPush: 'Commit staged changes and try to push',
  commitAndPush: 'Commit staged changes and push',
  checkOutBranchToSync: 'Check out a branch before syncing commits',
  publishBranchFirstToSync: 'Publish the branch first to sync commits',
  useCommitAndForcePush: 'Use Commit & Force Push — remote only has older copies of local commits',
  commitThenPullPush: 'Commit, then pull and push',
  commitDisabledReason: (reason) => reason,
  commitDisabledStatus: englishCommitDisabledStatus,
  statusNotPublished: 'Not published',
  statusNoBranch: 'No branch'
}

type CommitDropdownItems = {
  commit: DropdownItem
  commitPush: DropdownItem
  commitSync: DropdownItem
}

/** Why nothing can be committed yet, in words; null and undefined when something can. */
type CommitBlocker = { title: string | null; status: string | undefined }

function isBranchStatusPending(ctx: DropdownActionContext): boolean {
  return ctx.upstreamLoading || ctx.publishBlockedByPRLoading || ctx.publishBlockedByMergedPR
}

/** The reasons that outrank every other one, in both compound titles. */
function pendingBranchTitle(ctx: DropdownActionContext, copy: CommitDropdownCopy): string | null {
  if (ctx.upstreamLoading) {
    return copy.checkingBranchStatus
  }
  if (ctx.publishBlockedByPRLoading) {
    return copy.checkingPrStatus
  }
  return ctx.publishBlockedByMergedPR ? copy.prAlreadyMerged : null
}

// Match Push: without upstream, Commit & Push requires a known open-review head.
function pushesToReviewHead(ctx: DropdownActionContext): boolean {
  return !ctx.hasUpstream && ctx.hasOpenHostedReview && ctx.canPushLinkedReviewWithoutUpstream
}

function commitPushTitle(
  ctx: DropdownActionContext,
  copy: CommitDropdownCopy,
  commitBlockedTitle: string | null
): string {
  const pendingTitle = pendingBranchTitle(ctx, copy)
  if (pendingTitle !== null) {
    return pendingTitle
  }
  if (ctx.publishBlockedByDetachedHead) {
    return copy.checkOutBranchToPush
  }
  if (ctx.pushBlockedByOpenHostedReviewTarget) {
    return copy.linkedReviewTargetUnavailable
  }
  if (!ctx.hasUpstream && !pushesToReviewHead(ctx)) {
    return copy.publishBranchFirstToPush
  }
  if (commitBlockedTitle !== null) {
    return commitBlockedTitle
  }
  if (ctx.shouldForcePushWithLease) {
    return copy.commitAndForcePush
  }
  return ctx.behind > 0 ? copy.commitAndTryPush : copy.commitAndPush
}

function commitSyncTitle(
  ctx: DropdownActionContext,
  copy: CommitDropdownCopy,
  commitBlockedTitle: string | null
): string {
  const pendingTitle = pendingBranchTitle(ctx, copy)
  if (pendingTitle !== null) {
    return pendingTitle
  }
  if (ctx.publishBlockedByDetachedHead) {
    return copy.checkOutBranchToSync
  }
  if (!ctx.hasUpstream) {
    // Point to the existing Publish Branch primary instead of naming a nonexistent compound action.
    return copy.publishBranchFirstToSync
  }
  if (commitBlockedTitle !== null) {
    return commitBlockedTitle
  }
  return ctx.shouldForcePushWithLease ? copy.useCommitAndForcePush : copy.commitThenPullPush
}

function commitPushItem(
  ctx: DropdownActionContext,
  copy: CommitDropdownCopy,
  commitBlocker: CommitBlocker,
  branchBlockedStatus: string | undefined
): DropdownItem {
  const title = commitPushTitle(ctx, copy, commitBlocker.title)
  const blockedStatus = pushesToReviewHead(ctx)
    ? commitBlocker.status
    : (branchBlockedStatus ?? commitBlocker.status)
  return {
    kind: 'commit_push',
    label: ctx.shouldForcePushWithLease ? copy.commitForcePush : copy.commitPush,
    title,
    status: isBranchStatusPending(ctx) ? undefined : blockedStatus,
    disabled:
      ctx.globalBusy ||
      isBranchStatusPending(ctx) ||
      (!ctx.hasUpstream && !pushesToReviewHead(ctx)) ||
      ctx.publishBlockedByDetachedHead ||
      ctx.commitDisabledReason !== null
  }
}

function commitSyncItem(
  ctx: DropdownActionContext,
  copy: CommitDropdownCopy,
  commitBlocker: CommitBlocker,
  branchBlockedStatus: string | undefined
): DropdownItem {
  const title = commitSyncTitle(ctx, copy, commitBlocker.title)
  return {
    kind: 'commit_sync',
    label: copy.commitSync,
    title,
    status: isBranchStatusPending(ctx) ? undefined : (branchBlockedStatus ?? commitBlocker.status),
    disabled:
      ctx.globalBusy ||
      ctx.upstreamLoading ||
      !ctx.hasUpstream ||
      ctx.publishBlockedByDetachedHead ||
      ctx.shouldForcePushWithLease ||
      ctx.commitDisabledReason !== null
  }
}

export function buildCommitDropdownItems(
  ctx: DropdownActionContext,
  copy: CommitDropdownCopy = ENGLISH_COMMIT_DROPDOWN_COPY
): CommitDropdownItems {
  const { upstreamLoading, hasUpstream, publishBlockedByDetachedHead, commitDisabledReason } = ctx
  const commitBlocker: CommitBlocker = {
    title: commitDisabledReason === null ? null : copy.commitDisabledReason(commitDisabledReason),
    status:
      commitDisabledReason === null ? undefined : copy.commitDisabledStatus(commitDisabledReason)
  }
  // Branch blockers outrank commit blockers, matching the titles above.
  const branchBlockedStatus = publishBlockedByDetachedHead
    ? copy.statusNoBranch
    : !upstreamLoading && !hasUpstream
      ? copy.statusNotPublished
      : undefined

  const commit: DropdownItem = {
    kind: 'commit',
    label: copy.commit,
    title: commitBlocker.title ?? copy.commitStagedChanges,
    status: commitBlocker.status,
    disabled: !ctx.canCommit
  }
  // Committing changes divergence, so compound labels must omit pre-commit counts.
  const commitPush = commitPushItem(ctx, copy, commitBlocker, branchBlockedStatus)
  const commitSync = commitSyncItem(ctx, copy, commitBlocker, branchBlockedStatus)
  return { commit, commitPush, commitSync }
}
