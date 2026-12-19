import type { WorkspaceMembershipRoots } from './project-membership-roots'
import { releaseWindowClaims } from './window-claim-mutations'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'
import { desiredOwners } from './window-owner-resolution'

/**
 * Sparse: the non-main window each claimed bot home would fall to if only its own claim were
 * released, i.e. the enclosing window a nested bot's "Move to Main" would really land in.
 */
export function botReleaseOwnersOf(
  windowClaims: readonly WindowClaims[],
  membershipRoots: WorkspaceMembershipRoots
): Map<WorkspaceIdentity, string> {
  const owners = new Map<WorkspaceIdentity, string>()
  const anchors = membershipRoots.enclosingClaimAnchorByIdentity
  if (!anchors || anchors.size === 0) {
    return owners
  }
  for (const entry of windowClaims) {
    if (entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    for (const claim of entry.claims) {
      if (claim.kind !== 'bot') {
        continue
      }
      const home = workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)
      // Only a home under a claimed anchor can resolve anywhere but Main once its claim goes.
      if (!anchors.has(home)) {
        continue
      }
      // The home's strict enclosing anchor never depends on the home's own claim, so these roots still hold.
      const released = releaseWindowClaims(windowClaims, entry.windowKey, claim).windows
      const owner = desiredOwners(
        released,
        [{ id: claim.homeWorkspaceKey, hostId: claim.hostId }],
        membershipRoots
      ).get(home)
      if (owner !== undefined && owner !== MAIN_WINDOW_KEY) {
        owners.set(home, owner)
      }
    }
  }
  return owners
}
