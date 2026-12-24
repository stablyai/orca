import { isNonProjectWorkspaceRow, type WorkspaceMembershipRoots } from './project-membership-roots'
import {
  MAIN_WINDOW_KEY,
  isFloatingTerminalWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'
import { indexClaimOwners, ownerAbove, type ClaimOwnerIndex } from './window-owner-resolution'

/** Where `claim` lands if only its own claim is released: with what encloses it, else in Main. */
export function resolveClaimReleaseOwner(
  owners: ClaimOwnerIndex,
  claim: WindowClaim,
  membershipRoots: WorkspaceMembershipRoots
): string {
  if (claim.kind === 'project' || claim.kind === 'group' || isFloatingTerminalWindowClaim(claim)) {
    return MAIN_WINDOW_KEY
  }
  const id = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
  const identity = workspaceIdentityOf(claim.hostId, id)
  const followsProject = !isNonProjectWorkspaceRow({ id })
  return ownerAbove(identity, owners, membershipRoots, { followsProject }) ?? MAIN_WINDOW_KEY
}

/**
 * Sparse map of directly claimed non-floating workspaces and bot homes whose single-item release
 * lands in a non-main enclosing window rather than Main.
 */
export function releaseOwnersByWorkspaceOf(
  windowClaims: readonly WindowClaims[],
  membershipRoots: WorkspaceMembershipRoots
): Map<WorkspaceIdentity, string> {
  const index = indexClaimOwners(windowClaims)
  const owners = new Map<WorkspaceIdentity, string>()
  for (const claim of windowClaims.flatMap((entry) => entry.claims)) {
    const owner = resolveClaimReleaseOwner(index, claim, membershipRoots)
    if (owner !== MAIN_WINDOW_KEY && claim.kind !== 'project') {
      const id = claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
      owners.set(workspaceIdentityOf(claim.hostId, id), owner)
    }
  }
  return owners
}
