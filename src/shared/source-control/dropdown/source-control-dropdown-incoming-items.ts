import type { DropdownItem, DropdownStatus } from './source-control-dropdown-item-types'
import type { DropdownActionContext } from './source-control-dropdown-action-context'
import { formatBehindStatus, formatSyncStatus } from './source-control-dropdown-labels'
import type { RemoteDropdownCopy } from './source-control-dropdown-remote-copy'

function remoteBlockedStatus(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy
): string | undefined {
  if (ctx.publishBlockedByDetachedHead) {
    return copy.statusNoBranch
  }
  return !ctx.upstreamLoading && !ctx.hasUpstream ? copy.statusNotPublished : undefined
}

// Pull-side counts can be stale until a fetch, and these actions fetch first, so they stay clickable.
function incomingStatus(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy,
  incoming: string | undefined
): DropdownStatus {
  const blocked = remoteBlockedStatus(ctx, copy)
  if (blocked || ctx.upstreamLoading) {
    return { status: blocked }
  }
  return incoming
    ? { status: incoming, statusTone: 'active' }
    : { status: copy.statusUpToDate, idle: true }
}

function behindStatus(ctx: DropdownActionContext): string | undefined {
  return ctx.behind > 0 && !ctx.shouldForcePushWithLease
    ? formatBehindStatus(ctx.behind)
    : undefined
}

/** The branch or review state every pull-side and publish title reports before its own reason. */
export function reviewStateTitle(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy
): string | undefined {
  if (ctx.upstreamLoading) {
    return copy.checkingBranchStatus
  }
  if (ctx.publishBlockedByPRLoading) {
    return copy.checkingPrStatus
  }
  return ctx.publishBlockedByMergedPR ? copy.prAlreadyMerged : undefined
}

/** Why a pull-side action is unavailable or pointless, or undefined when the counts decide. */
function incomingBlockedTitle(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy,
  reasons: { detachedHead: string; unpublished: string; onlyOlderCopies: string }
): string | undefined {
  const reviewState = reviewStateTitle(ctx, copy)
  if (reviewState !== undefined) {
    return reviewState
  }
  if (ctx.publishBlockedByDetachedHead) {
    return reasons.detachedHead
  }
  if (!ctx.hasUpstream) {
    return reasons.unpublished
  }
  return ctx.shouldForcePushWithLease ? reasons.onlyOlderCopies : undefined
}

function isIncomingDisabled(ctx: DropdownActionContext): boolean {
  return (
    ctx.globalBusy || ctx.upstreamLoading || !ctx.hasUpstream || ctx.publishBlockedByDetachedHead
  )
}

export function buildPullItem(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownItem {
  return {
    kind: 'pull',
    label: copy.pull,
    ...incomingStatus(ctx, copy, behindStatus(ctx)),
    title:
      incomingBlockedTitle(ctx, copy, {
        detachedHead: copy.checkOutBranchToPull,
        unpublished: copy.publishBranchFirstToPull,
        onlyOlderCopies: copy.nothingNewToPull
      }) ?? (ctx.behind === 0 ? copy.nothingToPull : copy.pullCount(ctx.behind)),
    disabled: isIncomingDisabled(ctx)
  }
}

export function buildFastForwardItem(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy
): DropdownItem {
  return {
    kind: 'fast_forward',
    label: copy.fastForward,
    ...fastForwardStatus(ctx, copy),
    title:
      incomingBlockedTitle(ctx, copy, {
        detachedHead: copy.checkOutBranchToFastForward,
        unpublished: copy.publishBranchFirstToFastForward,
        onlyOlderCopies: copy.nothingNewToFastForward
      }) ?? fastForwardCountTitle(ctx, copy),
    disabled: isIncomingDisabled(ctx)
  }
}

function fastForwardStatus(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownStatus {
  const diverged = ctx.behind > 0 && ctx.ahead > 0 && !ctx.shouldForcePushWithLease
  return diverged && !remoteBlockedStatus(ctx, copy) && !ctx.upstreamLoading
    ? { status: copy.statusMayFail, statusTone: 'warning' }
    : incomingStatus(ctx, copy, behindStatus(ctx))
}

function fastForwardCountTitle(ctx: DropdownActionContext, copy: RemoteDropdownCopy): string {
  if (ctx.behind === 0) {
    return copy.nothingToFastForward
  }
  return ctx.ahead > 0 ? copy.tryFastForwardPull : copy.fastForwardCount(ctx.behind)
}

export function buildSyncItem(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownItem {
  const { ahead, behind, shouldForcePushWithLease } = ctx
  const moved = ahead > 0 || behind > 0
  return {
    kind: 'sync',
    label: copy.sync,
    ...(shouldForcePushWithLease
      ? {}
      : incomingStatus(ctx, copy, moved ? formatSyncStatus(ahead, behind) : undefined)),
    title:
      incomingBlockedTitle(ctx, copy, {
        detachedHead: copy.checkOutBranchToSync,
        unpublished: copy.publishBranchFirstToSync,
        onlyOlderCopies: copy.useForcePushToSync
      }) ?? (ahead === 0 && behind === 0 ? copy.branchUpToDate : copy.syncCounts(ahead, behind)),
    disabled: isIncomingDisabled(ctx) || shouldForcePushWithLease
  }
}
