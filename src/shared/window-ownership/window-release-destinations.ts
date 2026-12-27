import {
  MAIN_WINDOW_KEY,
  isNonFloatingWindowClaim,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from './window-claims'

function landingOf(claim: WindowClaim, snapshot: WindowOwnershipSnapshot): string {
  if (claim.kind === 'project') {
    return MAIN_WINDOW_KEY
  }
  const identity = workspaceIdentityOf(
    claim.hostId,
    claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
  )
  const landings =
    claim.kind === 'group' ? snapshot.ownerByWorkspace : snapshot.releaseOwnerByWorkspace
  return landings?.[identity] ?? MAIN_WINDOW_KEY
}

/** Every window that moving these claims back sends something to. */
export function releaseDestinationsOf(
  claims: readonly WindowClaim[],
  snapshot: WindowOwnershipSnapshot
): ReadonlySet<string> {
  return new Set(claims.filter(isNonFloatingWindowClaim).map((claim) => landingOf(claim, snapshot)))
}

/** Same, for everything a window holds; an item nested in that same window lands with its parent. */
export function windowReleaseDestinations(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot
): ReadonlySet<string> {
  const claims = snapshot.claims.find((entry) => entry.windowKey === windowKey)?.claims ?? []
  const destinations = new Set(releaseDestinationsOf(claims, snapshot))
  destinations.delete(windowKey)
  return destinations
}

export function landsOnlyInMain(destinations: ReadonlySet<string>): boolean {
  return [...destinations].every((windowKey) => windowKey === MAIN_WINDOW_KEY)
}
