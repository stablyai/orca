// Group claims hide groups of the one shared layout from every window but their holder; the layout is never split.

import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  assignWindowClaim,
  filterWindowClaims,
  type WindowClaimMutationResult
} from './window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type GroupWindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'
import { ownerOf } from './window-owner-resolution'

/** Each group's tab ids, for every workspace whose layout main has read; an absent workspace is not judged. */
export type LayoutGroupsByWorkspace = ReadonlyMap<
  WorkspaceIdentity,
  ReadonlyMap<string, readonly string[]>
>

/** Sparse: a workspace's claimed groups and their windows; empty with no tab window. */
export type GroupOwners = ReadonlyMap<WorkspaceIdentity, ReadonlyMap<string, string>>

export type GroupOwnerChange = {
  readonly workspace: WorkspaceIdentity
  readonly groupId: string
  readonly fromWindowKey: string
  readonly toWindowKey: string
}

export type GroupOwnerTransferBatch = {
  readonly fromWindowKey: string
  readonly toWindowKey: string
  readonly groups: readonly { readonly workspace: WorkspaceIdentity; readonly groupId: string }[]
}

export type GroupOwnerDiff = {
  readonly changes: readonly GroupOwnerChange[]
  readonly batches: readonly GroupOwnerTransferBatch[]
}

/** Both ownership levels; the group level never depends on the workspace level. */
export type OwnershipLevels = {
  readonly workspaces: ReadonlyMap<WorkspaceIdentity, string>
  readonly groups: GroupOwners
}

/** What a window draws of a workspace: all of it (no group claimed), none, or these groups. */
export type WorkspaceShare =
  | { readonly kind: 'all' }
  | { readonly kind: 'none' }
  | { readonly kind: 'groups'; readonly groupIds: ReadonlySet<string> }

export function ownerOfGroup(
  owners: OwnershipLevels,
  workspace: WorkspaceIdentity,
  groupId: string
): string {
  return owners.groups.get(workspace)?.get(groupId) ?? ownerOf(owners.workspaces, workspace)
}

/** A group closes when its last tab does, so a group that exists is live; an empty one is a new split
 * (`createEmptyGroup`, S7) that must stay in its window until its first tab. */
function liveGroup(
  layoutGroups: LayoutGroupsByWorkspace,
  workspace: WorkspaceIdentity,
  groupId: string
): boolean {
  return layoutGroups.get(workspace)?.has(groupId) ?? true
}

/** Pure: each group claim's window, skipping claims whose group is gone from a read layout (S5). */
export function desiredGroupOwners(
  windowClaims: readonly WindowClaims[],
  layoutGroups: LayoutGroupsByWorkspace
): Map<WorkspaceIdentity, Map<string, string>> {
  const desired = new Map<WorkspaceIdentity, Map<string, string>>()
  for (const entry of windowClaims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (claim.kind !== 'group') {
        continue
      }
      const workspace = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
      if (!liveGroup(layoutGroups, workspace, claim.groupId)) {
        continue
      }
      let groups = desired.get(workspace)
      if (!groups) {
        groups = new Map()
        desired.set(workspace, groups)
      }
      if (!groups.has(claim.groupId)) {
        groups.set(claim.groupId, entry.windowKey)
      }
    }
  }
  return desired
}

/** Groups whose resolved window changes; unclaimed groups move with their workspace's own diff. */
export function diffGroupOwners(
  applied: OwnershipLevels,
  desired: OwnershipLevels
): GroupOwnerDiff {
  const changes: GroupOwnerChange[] = []
  const seen = new Set<string>()
  for (const level of [applied.groups, desired.groups]) {
    for (const [workspace, groups] of level) {
      for (const groupId of groups.keys()) {
        const key = `${workspace}\0${groupId}`
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        const fromWindowKey = ownerOfGroup(applied, workspace, groupId)
        const toWindowKey = ownerOfGroup(desired, workspace, groupId)
        if (fromWindowKey !== toWindowKey) {
          changes.push({ workspace, groupId, fromWindowKey, toWindowKey })
        }
      }
    }
  }
  const batchMap = new Map<
    string,
    {
      fromWindowKey: string
      toWindowKey: string
      groups: GroupOwnerTransferBatch['groups'][number][]
    }
  >()
  for (const change of changes) {
    const key = `${change.fromWindowKey}\0${change.toWindowKey}`
    const batch = batchMap.get(key) ?? {
      fromWindowKey: change.fromWindowKey,
      toWindowKey: change.toWindowKey,
      groups: []
    }
    batch.groups.push({ workspace: change.workspace, groupId: change.groupId })
    batchMap.set(key, batch)
  }
  return { changes, batches: [...batchMap.values()] }
}

/** The share of `workspace` that `windowKey` draws, given the workspace's current group ids. */
export function workspaceShareOf(
  owners: OwnershipLevels,
  windowKey: string,
  workspace: WorkspaceIdentity,
  layoutGroupIds: readonly string[]
): WorkspaceShare {
  const owner = ownerOf(owners.workspaces, workspace)
  const claimed = owners.groups.get(workspace)
  if (!claimed?.size) {
    return owner === windowKey ? { kind: 'all' } : { kind: 'none' }
  }
  const groupIds = new Set(
    layoutGroupIds.filter((groupId) => ownerOfGroup(owners, workspace, groupId) === windowKey)
  )
  if (owner === windowKey) {
    // With no layout read yet, reserved claims still keep their groups out of the owner's share (§8).
    return layoutGroupIds.length > 0 && groupIds.size === layoutGroupIds.length
      ? { kind: 'all' }
      : { kind: 'groups', groupIds }
  }
  return groupIds.size ? { kind: 'groups', groupIds } : { kind: 'none' }
}

/** Drop group claims whose group is gone from a read layout (S5); a tab window left with none closes. */
export function pruneGroupClaimsForLayouts(
  windows: readonly WindowClaims[],
  layoutGroups: LayoutGroupsByWorkspace
): WindowClaimMutationResult {
  return filterWindowClaims(
    windows,
    (claim) =>
      claim.kind === 'group' &&
      !liveGroup(layoutGroups, workspaceIdentityOf(claim.hostId, claim.workspaceKey), claim.groupId)
  )
}

/** S7: a group split beside a claimed group joins that claim's window. */
export function joinAnchorGroupClaim(
  windows: readonly WindowClaims[],
  anchor: {
    readonly hostId: ExecutionHostId
    readonly workspaceKey: string
    readonly groupId: string
  },
  newGroupId: string
): WindowClaimMutationResult {
  const holder = windows.find((entry) =>
    entry.claims.some(
      (claim) =>
        claim.kind === 'group' &&
        claim.hostId === anchor.hostId &&
        claim.workspaceKey === anchor.workspaceKey &&
        claim.groupId === anchor.groupId
    )
  )
  if (!holder) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  const claim: GroupWindowClaim = {
    kind: 'group',
    hostId: anchor.hostId,
    workspaceKey: anchor.workspaceKey,
    groupId: newGroupId
  }
  return assignWindowClaim(windows, holder.windowKey, claim)
}

/** Drop `returnTo` once an explicit split separates the claimed group from its origin strip. */
export function clearGroupReturnTo(
  windows: readonly WindowClaims[],
  workspace: WorkspaceIdentity,
  groupId: string
): WindowClaimMutationResult {
  const affectedWindowKeys: string[] = []
  let changed = false
  const nextWindows = windows.map((entry) => {
    let entryChanged = false
    const claims = entry.claims.map((claim) => {
      if (
        claim.kind === 'group' &&
        workspaceIdentityOf(claim.hostId, claim.workspaceKey) === workspace &&
        claim.groupId === groupId &&
        claim.returnTo !== undefined
      ) {
        const { returnTo: _drop, ...rest } = claim
        entryChanged = true
        return rest
      }
      return claim
    })
    if (!entryChanged) {
      return entry
    }
    changed = true
    affectedWindowKeys.push(entry.windowKey)
    return { ...entry, claims }
  })
  return changed
    ? { windows: nextWindows, windowsToClose: [], affectedWindowKeys }
    : { windows, windowsToClose: [], affectedWindowKeys: [] }
}

/** Update `returnTo.beforeTabId` for popped-out groups after a remote reorder across a folded strip. */
export function updateGroupReturnToAnchors(
  windows: readonly WindowClaims[],
  workspace: WorkspaceIdentity,
  beforeTabIdByGroupId: ReadonlyMap<string, string | null>
): WindowClaimMutationResult {
  const affectedWindowKeys: string[] = []
  let changed = false
  const nextWindows = windows.map((entry) => {
    let entryChanged = false
    const claims = entry.claims.map((claim) => {
      if (
        claim.kind === 'group' &&
        workspaceIdentityOf(claim.hostId, claim.workspaceKey) === workspace &&
        claim.returnTo !== undefined &&
        beforeTabIdByGroupId.has(claim.groupId)
      ) {
        const nextBefore = beforeTabIdByGroupId.get(claim.groupId) ?? null
        if (claim.returnTo.beforeTabId !== nextBefore) {
          entryChanged = true
          return { ...claim, returnTo: { ...claim.returnTo, beforeTabId: nextBefore } }
        }
      }
      return claim
    })
    if (!entryChanged) {
      return entry
    }
    changed = true
    affectedWindowKeys.push(entry.windowKey)
    return { ...entry, claims }
  })
  return changed
    ? { windows: nextWindows, windowsToClose: [], affectedWindowKeys }
    : { windows, windowsToClose: [], affectedWindowKeys: [] }
}
