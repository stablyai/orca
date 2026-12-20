import type { WorkspaceMembershipRoots } from './project-membership-roots'
import { releaseWindowClaims } from './window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  isFloatingTerminalWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'
import { desiredOwners } from './window-owner-resolution'

/**
 * Where `claim` lands if only its direct claim on `windowKey` is released.
 * Uses the same desired-owner resolver as main's reconciler.
 */
export function resolveClaimReleaseOwner(
  windowClaims: readonly WindowClaims[],
  windowKey: string,
  claim: WindowClaim,
  membershipRoots: WorkspaceMembershipRoots
): string {
  if (claim.kind === 'project' || claim.kind === 'group' || isFloatingTerminalWindowClaim(claim)) {
    return MAIN_WINDOW_KEY
  }
  const workspaceKey = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
  const identity = workspaceIdentityOf(claim.hostId, workspaceKey)
  const released = releaseWindowClaims(windowClaims, windowKey, claim).windows
  return (
    desiredOwners(released, [{ id: workspaceKey, hostId: claim.hostId }], membershipRoots).get(
      identity
    ) ?? MAIN_WINDOW_KEY
  )
}

/**
 * Sparse map of directly claimed non-floating workspaces and bot homes whose single-item release
 * lands in a non-main enclosing window rather than Main.
 */
export function releaseOwnersByWorkspaceOf(
  windowClaims: readonly WindowClaims[],
  membershipRoots: WorkspaceMembershipRoots
): Map<WorkspaceIdentity, string> {
  const owners = new Map<WorkspaceIdentity, string>()
  for (const entry of windowClaims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (
        claim.kind === 'project' ||
        claim.kind === 'group' ||
        isFloatingTerminalWindowClaim(claim)
      ) {
        continue
      }
      const workspaceKey = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
      const identity = workspaceIdentityOf(claim.hostId, workspaceKey)
      const owner = resolveClaimReleaseOwner(windowClaims, entry.windowKey, claim, membershipRoots)
      if (owner !== MAIN_WINDOW_KEY) {
        owners.set(identity, owner)
      }
    }
  }
  return owners
}
