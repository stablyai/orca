import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from './window-claims'
import type { WindowDropTab } from './window-ownership-contracts'

export type TabWindowWorkspace = {
  readonly hostId: ExecutionHostId
  readonly workspaceKey: string
}

/** Where a tab or group can go besides a new window: the workspace's window and its tab windows. */
export type TabWindowDestination = {
  readonly windowKey: string
  /** The workspace's own window rather than one of its tab windows. */
  readonly isWorkspaceWindow: boolean
}

function isGroupClaimOf(claim: WindowClaim, workspace: TabWindowWorkspace): boolean {
  return (
    claim.kind === 'group' &&
    claim.hostId === workspace.hostId &&
    claim.workspaceKey === workspace.workspaceKey
  )
}

/** Window keys of the tab windows holding groups of this workspace, in window-number order. */
export function tabWindowKeysOfWorkspace(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace
): string[] {
  const keys: string[] = []
  for (const entry of snapshot.claims) {
    if (
      entry.claims.length > 0 &&
      entry.claims.every((claim) => isGroupClaimOf(claim, workspace))
    ) {
      keys.push(entry.windowKey)
    }
  }
  return keys
}

/** The window that draws the workspace's unclaimed groups. */
export function workspaceWindowKeyOf(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace
): string {
  return (
    snapshot.ownerByWorkspace[workspaceIdentityOf(workspace.hostId, workspace.workspaceKey)] ??
    MAIN_WINDOW_KEY
  )
}

/** Move to Window targets seen from `fromWindowKey`: other tab windows of the workspace, then its own window. */
export function tabWindowDestinations(
  snapshot: WindowOwnershipSnapshot,
  workspace: TabWindowWorkspace,
  fromWindowKey: string
): TabWindowDestination[] {
  const destinations: TabWindowDestination[] = tabWindowKeysOfWorkspace(snapshot, workspace)
    .filter((windowKey) => windowKey !== fromWindowKey)
    .map((windowKey) => ({ windowKey, isWorkspaceWindow: false }))
  const workspaceWindowKey = workspaceWindowKeyOf(snapshot, workspace)
  if (workspaceWindowKey !== fromWindowKey) {
    destinations.push({ windowKey: workspaceWindowKey, isWorkspaceWindow: true })
  }
  return destinations
}

/**
 * What letting go of a tab over a window does. The drop and the outline both ask here, so they
 * can't disagree. Only the desktop gives a tab a new window; a window that can't take it refuses.
 */
export function planTabDrop(
  snapshot: WindowOwnershipSnapshot,
  tab: WindowDropTab,
  fromWindowKey: string,
  target: string | null
): 'move' | 'new-window' | 'nothing' {
  if (target === null) {
    return tab.canMoveToNewWindow ? 'new-window' : 'nothing'
  }
  return tabWindowDestinations(snapshot, tab, fromWindowKey).some(
    ({ windowKey }) => windowKey === target
  )
    ? 'move'
    : 'nothing'
}
