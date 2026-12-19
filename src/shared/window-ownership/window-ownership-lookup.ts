import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  type ProjectIdentity,
  type ProjectWindowClaim,
  type WindowClaim,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from './window-claims'

export type PoppedProjectWindowEntry = {
  readonly windowKey: string
  readonly windowNumber: number
  readonly claim: ProjectWindowClaim
}

/** Pre-indexed O(1) view of a WindowOwnershipSnapshot, rebuilt once per ownership change. */
export type WindowOwnershipLookup = {
  readonly snapshot: WindowOwnershipSnapshot
  readonly hasNonMainOwners: boolean
  readonly windowNumberByKey: ReadonlyMap<string, number>
  readonly primaryClaimByWindowKey: ReadonlyMap<string, WindowClaim>
  readonly ownerByProject: ReadonlyMap<ProjectIdentity, string>
  readonly projectWindowByProjectId: ReadonlyMap<ProjectIdentity, PoppedProjectWindowEntry>
  /** One entry per project claim of a project window, so a window holding N projects appears N times. */
  readonly orderedProjectWindows: readonly PoppedProjectWindowEntry[]
}

const EMPTY_SNAPSHOT: WindowOwnershipSnapshot = {
  claims: [],
  ownerByWorkspace: {}
}

export const EMPTY_WINDOW_OWNERSHIP_LOOKUP: WindowOwnershipLookup = {
  snapshot: EMPTY_SNAPSHOT,
  hasNonMainOwners: false,
  windowNumberByKey: new Map([[MAIN_WINDOW_KEY, 1]]),
  primaryClaimByWindowKey: new Map(),
  ownerByProject: new Map(),
  projectWindowByProjectId: new Map(),
  orderedProjectWindows: []
}

export function buildWindowOwnershipLookup(
  snapshot: WindowOwnershipSnapshot
): WindowOwnershipLookup {
  const hasWorkspaceOwners = Object.keys(snapshot.ownerByWorkspace).length > 0
  if (snapshot.claims.length === 0 && !hasWorkspaceOwners) {
    return snapshot === EMPTY_SNAPSHOT
      ? EMPTY_WINDOW_OWNERSHIP_LOOKUP
      : { ...EMPTY_WINDOW_OWNERSHIP_LOOKUP, snapshot }
  }

  const windowNumberByKey = new Map<string, number>([[MAIN_WINDOW_KEY, 1]])
  const primaryClaimByWindowKey = new Map<string, WindowClaim>()
  const ownerByProject = new Map<ProjectIdentity, string>()
  const projectWindowByProjectId = new Map<ProjectIdentity, PoppedProjectWindowEntry>()
  const orderedProjectWindows: PoppedProjectWindowEntry[] = []

  let fallbackWindowNumber = 2
  for (const entry of snapshot.claims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY || entry.claims.length === 0) {
      continue
    }
    const windowNumber = entry.windowNumber ?? fallbackWindowNumber
    fallbackWindowNumber = Math.max(fallbackWindowNumber, windowNumber) + 1
    windowNumberByKey.set(entry.windowKey, windowNumber)
    const primary = entry.claims[0]
    primaryClaimByWindowKey.set(entry.windowKey, primary)
    // A project window may hold several projects (a whole project group); each gets its own entry.
    for (const claim of entry.claims) {
      if (claim.kind !== 'project') {
        continue
      }
      const projectId = projectIdentityOf(claim.hostId, claim.repoId)
      ownerByProject.set(projectId, entry.windowKey)
      if (primary.kind === 'project') {
        const projectEntry: PoppedProjectWindowEntry = {
          windowKey: entry.windowKey,
          windowNumber,
          claim
        }
        projectWindowByProjectId.set(projectId, projectEntry)
        orderedProjectWindows.push(projectEntry)
      }
    }
  }

  return {
    snapshot,
    hasNonMainOwners: hasWorkspaceOwners || windowNumberByKey.size > 1,
    windowNumberByKey,
    primaryClaimByWindowKey,
    ownerByProject,
    projectWindowByProjectId,
    orderedProjectWindows
  }
}

export function ownerWindowKeyOfWorkspaceIdentity(
  lookup: WindowOwnershipLookup,
  identity: WorkspaceIdentity
): string {
  return lookup.snapshot.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
}

export function ownerWindowKeyOfProjectIdentity(
  lookup: WindowOwnershipLookup,
  hostId: ExecutionHostId,
  repoId: string
): string {
  return lookup.ownerByProject.get(projectIdentityOf(hostId, repoId)) ?? MAIN_WINDOW_KEY
}

/** O(1): returns the owning window key when another window owns this workspace, else null. */
export function markerWindowKeyForWorkspace(
  lookup: WindowOwnershipLookup,
  identity: WorkspaceIdentity,
  thisWindowKey: string
): string | null {
  if (!lookup.hasNonMainOwners && thisWindowKey === MAIN_WINDOW_KEY) {
    return null
  }
  const ownerKey = ownerWindowKeyOfWorkspaceIdentity(lookup, identity)
  return ownerKey !== thisWindowKey ? ownerKey : null
}

/** O(1): true when another window owns `identity` (waiting until a secondary window's own claim commits). */
export function isWorkspaceOwnedByOtherWindow(
  lookup: WindowOwnershipLookup | undefined,
  identity: WorkspaceIdentity,
  thisWindowKey: string = MAIN_WINDOW_KEY
): boolean {
  if (!lookup) {
    return false
  }
  if (thisWindowKey !== MAIN_WINDOW_KEY && !lookup.primaryClaimByWindowKey.has(thisWindowKey)) {
    return false
  }
  return markerWindowKeyForWorkspace(lookup, identity, thisWindowKey) !== null
}

/** O(1): returns the owning window key when another window owns this project, else null. */
export function markerWindowKeyForProject(
  lookup: WindowOwnershipLookup,
  hostId: ExecutionHostId,
  repoId: string,
  thisWindowKey: string
): string | null {
  if (!lookup.hasNonMainOwners && thisWindowKey === MAIN_WINDOW_KEY) {
    return null
  }
  const ownerKey = ownerWindowKeyOfProjectIdentity(lookup, hostId, repoId)
  return ownerKey !== thisWindowKey ? ownerKey : null
}
