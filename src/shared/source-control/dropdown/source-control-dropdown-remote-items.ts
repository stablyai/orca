import type { DropdownItem, DropdownStatus } from './source-control-dropdown-item-types'
import type { DropdownActionContext } from './source-control-dropdown-action-context'
import {
  formatBehindStatus,
  formatRebaseBaseRef,
  isRemoteRebaseBaseRef
} from './source-control-dropdown-labels'
import {
  buildFastForwardItem,
  buildPullItem,
  buildSyncItem,
  reviewStateTitle
} from './source-control-dropdown-incoming-items'
import { buildForcePushItem, buildPushItem } from './source-control-dropdown-push-items'
import {
  ENGLISH_REMOTE_DROPDOWN_COPY,
  type RemoteDropdownCopy
} from './source-control-dropdown-remote-copy'

export type RemoteDropdownItems = {
  push: DropdownItem
  forcePush: DropdownItem
  pull: DropdownItem
  fastForward: DropdownItem
  sync: DropdownItem
  rebase: DropdownItem
  fetch: DropdownItem
  publish: DropdownItem
}

export function buildRemoteDropdownItems(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy = ENGLISH_REMOTE_DROPDOWN_COPY
): RemoteDropdownItems {
  return {
    push: buildPushItem(ctx, copy),
    forcePush: buildForcePushItem(ctx, copy),
    pull: buildPullItem(ctx, copy),
    fastForward: buildFastForwardItem(ctx, copy),
    sync: buildSyncItem(ctx, copy),
    rebase: buildRebaseItem(ctx, copy),
    fetch: {
      kind: 'fetch',
      label: copy.fetch,
      title: copy.fetchTitle,
      disabled: ctx.globalBusy
    },
    publish: buildPublishItem(ctx, copy)
  }
}

function buildRebaseItem(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownItem {
  const { rebaseBaseRef, rebaseBehindCount } = ctx
  const baseLabel = rebaseBaseRef ? formatRebaseBaseRef(rebaseBaseRef) : null
  const hasRemoteBaseRef = isRemoteRebaseBaseRef(rebaseBaseRef)
  const remoteBaseLabel = hasRemoteBaseRef ? baseLabel : null
  return {
    kind: 'rebase_base',
    label: baseLabel
      ? (copy.rebaseOntoNamedBase ?? copy.rebaseFromNamedBase)(baseLabel)
      : copy.rebaseFromBase,
    title: rebaseTitle(ctx, copy, remoteBaseLabel),
    ...rebaseStatus(ctx, copy, remoteBaseLabel),
    // A known zero is a no-op; an unmeasured base stays available because the rebase fetches first.
    idle: rebaseBehindCount === 0,
    disabled: ctx.globalBusy || !rebaseBaseRef || !hasRemoteBaseRef || ctx.rebaseBlockedByDirtyTree
  }
}

function rebaseTitle(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy,
  remoteBaseLabel: string | null
): string {
  if (!remoteBaseLabel) {
    return copy.rebaseChooseRemoteBase
  }
  if (ctx.rebaseBlockedByDirtyTree) {
    return copy.rebaseCommitOrStashFirst ?? copy.rebaseDirtyHint
  }
  return ctx.hasDirtyLocalChanges
    ? copy.rebaseDirtyHint
    : copy.rebaseWithLatestFrom(remoteBaseLabel)
}

function rebaseStatus(
  ctx: DropdownActionContext,
  copy: RemoteDropdownCopy,
  remoteBaseLabel: string | null
): DropdownStatus {
  if (ctx.rebaseBehindCount !== null && ctx.rebaseBehindCount > 0) {
    return { status: formatBehindStatus(ctx.rebaseBehindCount), statusTone: 'warning' }
  }
  return remoteBaseLabel && ctx.hasDirtyLocalChanges ? { status: copy.statusStashFirst } : {}
}

function buildPublishItem(ctx: DropdownActionContext, copy: RemoteDropdownCopy): DropdownItem {
  return {
    kind: 'publish',
    label: publishLabel(ctx, copy),
    // Detached HEAD already reads "No Branch" in the label.
    status: ctx.hasUpstream && !ctx.upstreamLoading ? copy.statusPublished : undefined,
    title: reviewStateTitle(ctx, copy) ?? publishTitle(ctx, copy),
    disabled:
      ctx.globalBusy ||
      ctx.upstreamLoading ||
      ctx.hasUpstream ||
      ctx.publishBlockedByPRLoading ||
      ctx.publishBlockedByMergedPR ||
      ctx.publishBlockedByOpenHostedReview ||
      ctx.publishBlockedByDetachedHead ||
      ctx.publishBlockedByNoCommits
  }
}

function publishLabel(ctx: DropdownActionContext, copy: RemoteDropdownCopy): string {
  if (ctx.publishBlockedByMergedPR || ctx.publishBlockedByPRLoading) {
    return copy.publishPrStatus
  }
  if (ctx.publishBlockedByOpenHostedReview) {
    return copy.publishLinkedReview
  }
  return ctx.publishBlockedByDetachedHead ? copy.publishNoBranch : copy.publishBranch
}

function publishTitle(ctx: DropdownActionContext, copy: RemoteDropdownCopy): string {
  if (ctx.publishBlockedByOpenHostedReview) {
    return ctx.canPushLinkedReviewWithoutUpstream
      ? copy.linkedReviewBranchExists
      : copy.linkedReviewTargetUnavailable
  }
  if (ctx.publishBlockedByDetachedHead) {
    return copy.checkOutBranchToPublish
  }
  return ctx.hasUpstream ? copy.branchAlreadyPublished : copy.publishToOrigin
}
