import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isSidebarWindowClaims,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'

export function claimConflictsWith(existing: WindowClaim, incoming: WindowClaim): boolean {
  if (claimItemIdentity(existing) === claimItemIdentity(incoming)) {
    return true
  }
  return (
    incoming.kind === 'bot' &&
    existing.kind === 'workspace' &&
    workspaceIdentityOf(existing.hostId, existing.workspaceKey) ===
      workspaceIdentityOf(incoming.hostId, incoming.homeWorkspaceKey)
  )
}

export function hasBotClaimOnWorkspace(
  windows: readonly WindowClaims[],
  hostId: ExecutionHostId,
  workspaceKey: string
): boolean {
  const targetHome = workspaceIdentityOf(hostId, workspaceKey)
  return windows.some((entry) =>
    entry.claims.some(
      (claim) =>
        claim.kind === 'bot' &&
        workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey) === targetHome
    )
  )
}

export function botHomesOf(claims: readonly WindowClaim[]): Set<WorkspaceIdentity> {
  return new Set(
    claims.flatMap((claim) =>
      claim.kind === 'bot' ? [workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)] : []
    )
  )
}

/** `claimConflictsWith` against a whole batch, looked up instead of compared one by one. */
export function conflictsWithAnyOf(
  incoming: readonly WindowClaim[]
): (existing: WindowClaim) => boolean {
  const ids = new Set(incoming.map(claimItemIdentity))
  const botHomes = botHomesOf(incoming)
  return (existing) =>
    ids.has(claimItemIdentity(existing)) ||
    (existing.kind === 'workspace' &&
      botHomes.has(workspaceIdentityOf(existing.hostId, existing.workspaceKey)))
}

/** One pass over all claims, shared by every item of a batch. */
export type WindowClaimIndex = {
  readonly holderByItem: ReadonlyMap<ClaimItemIdentity, WindowClaims>
  readonly botHomes: ReadonlySet<WorkspaceIdentity>
  readonly sidebarWindows: ReadonlySet<WindowClaims>
}

export function indexWindowClaims(windows: readonly WindowClaims[]): WindowClaimIndex {
  const holderByItem = new Map<ClaimItemIdentity, WindowClaims>()
  for (const entry of windows) {
    for (const claim of entry.windowKey === MAIN_WINDOW_KEY ? [] : entry.claims) {
      const id = claimItemIdentity(claim)
      if (!holderByItem.has(id)) {
        holderByItem.set(id, entry)
      }
    }
  }
  return {
    holderByItem,
    botHomes: botHomesOf(windows.flatMap((entry) => entry.claims)),
    sidebarWindows: new Set(windows.filter((entry) => isSidebarWindowClaims(entry.claims)))
  }
}
