import type { ExecutionHostId } from '../execution-host/execution-host'
import {
  claimItemIdentity,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims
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
