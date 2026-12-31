import type { DropdownItem, DropdownStatus } from './source-control-dropdown-item-types'
import type { DropdownActionContext } from './source-control-dropdown-action-context'
import { formatAheadStatus } from './source-control-dropdown-labels'
import type { RemoteDropdownCopy } from './source-control-dropdown-remote-copy'

// Push can set upstream and coexist with force-with-lease; detached HEAD and unknown review targets
// still block both pushes, so force-with-lease cannot push the wrong review head.
function isPushDisabled(ctx: DropdownActionContext): boolean {
  return (
    ctx.globalBusy ||
    ctx.publishBlockedByDetachedHead ||
    ctx.publishBlockedByNoCommits ||
    ctx.pushBlockedByOpenHostedReviewTarget
  )
}

export function buildPushItem(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownItem {
  return {
    kind: 'push',
    label: copy.push,
    ...pushStatus(ctx, copy),
    title: pushTitle(ctx, copy),
    disabled: isPushDisabled(ctx)
  }
}

function pushStatus(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownStatus {
  if (ctx.publishBlockedByDetachedHead) {
    return { status: copy.statusNoBranch }
  }
  if (
    ctx.pushBlockedByOpenHostedReviewTarget ||
    ctx.upstreamLoading ||
    ctx.canPushUntrackedHostedReview
  ) {
    return {}
  }
  return ctx.hasUpstream ? outgoingStatus(ctx.ahead, copy) : { status: copy.statusSetsUpstream }
}

function outgoingStatus(commits: number, copy: RemoteDropdownCopy): DropdownStatus {
  return commits > 0
    ? { status: formatAheadStatus(commits), statusTone: 'active' }
    : { status: copy.statusUpToDate, idle: true }
}

function pushTitle(ctx: DropdownActionContext, copy: RemoteDropdownCopy): string {
  const { ahead, behind, upstreamStatus } = ctx
  if (ctx.publishBlockedByDetachedHead) {
    return copy.checkOutBranchToPush
  }
  if (ctx.publishBlockedByNoCommits) {
    return copy.nothingToPush
  }
  if (ctx.pushBlockedByOpenHostedReviewTarget) {
    return copy.linkedReviewTargetUnavailable
  }
  if (ctx.upstreamLoading) {
    return copy.pushAndSetUpstream
  }
  if (ctx.canPushUntrackedHostedReview) {
    return copy.pushToLinkedReview
  }
  if (!ctx.hasUpstream) {
    return copy.pushAndSetUpstream
  }
  if (ctx.shouldForcePushWithLease) {
    return copy.tryRegularPush
  }
  if (behind > 0 && ahead > 0) {
    return copy.pushMayNeedSync
  }
  if (ahead === 0) {
    return upstreamStatus?.upstreamName
      ? copy.nothingToPushTo(upstreamStatus.upstreamName)
      : copy.nothingToPush
  }
  return copy.pushCount(ahead)
}

export function buildForcePushItem(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy
): DropdownItem {
  return {
    kind: 'force_push',
    label: copy.forcePush,
    ...forcePushStatus(ctx, copy),
    title: forcePushTitle(ctx, copy),
    disabled: isPushDisabled(ctx)
  }
}

function forcePushStatus(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownStatus {
  if (ctx.publishBlockedByDetachedHead) {
    return { status: copy.statusNoBranch }
  }
  if (ctx.pushBlockedByOpenHostedReviewTarget || ctx.upstreamLoading || !ctx.hasUpstream) {
    return {}
  }
  return ctx.behind > 0 && !ctx.shouldForcePushWithLease
    ? { status: copy.statusReplaces(ctx.behind), statusTone: 'warning' }
    : outgoingStatus(ctx.pushLabelCount, copy)
}

function forcePushTitle(ctx: DropdownActionContext, copy: RemoteDropdownCopy): string {
  const { behind, branchCommitsAhead, pushLabelCount } = ctx
  const upstreamName = ctx.upstreamStatus?.upstreamName
  if (ctx.publishBlockedByDetachedHead) {
    return copy.checkOutBranchToForcePush
  }
  if (ctx.publishBlockedByNoCommits) {
    return copy.nothingToForcePush
  }
  if (ctx.pushBlockedByOpenHostedReviewTarget) {
    return copy.linkedReviewTargetUnavailable
  }
  if (ctx.upstreamLoading || !ctx.hasUpstream) {
    return copy.unpublishedForcePush(branchCommitsAhead)
  }
  if (pushLabelCount === 0 && behind === 0) {
    return upstreamName ? copy.nothingToForcePushTo(upstreamName) : copy.nothingToForcePush
  }
  return ctx.shouldForcePushWithLease
    ? copy.forcePushWithLease(branchCommitsAhead, upstreamName)
    : copy.manualForcePush(pushLabelCount, behind, upstreamName)
}
