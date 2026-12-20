import { getWorktreePathBasenameFromId } from '../worktree/id'
import { isNonFloatingWindowClaim, type WindowClaim } from './window-claims'

/** Claims that name a secondary window (non-floating claims, falling back to all claims when only floating). */
export function selectWindowTitleClaims(
  claims: readonly WindowClaim[] | undefined
): readonly WindowClaim[] {
  if (!claims || claims.length === 0) {
    return []
  }
  const nonFloating = claims.filter(isNonFloatingWindowClaim)
  return nonFloating.length > 0 ? nonFloating : claims
}

/** Per-claim fallback title when a claim is missing from the local display catalog. */
export function fallbackTitleForWindowClaim(claim: WindowClaim): string {
  switch (claim.kind) {
    case 'project':
      return claim.repoId
    case 'bot':
      return claim.botId
    case 'workspace':
      return getWorktreePathBasenameFromId(claim.workspaceKey) ?? claim.workspaceKey
    case 'group':
      return claim.groupId
  }
}

/** Format a secondary window title by listing all held non-floating items in stable claim order. */
export function formatWindowClaimsTitle(
  claims: readonly WindowClaim[] | undefined,
  describeClaim: (claim: WindowClaim, index: number) => string | null | undefined,
  fallbackForClaim?: (claim: WindowClaim) => string | null | undefined
): string | null {
  const titleClaims = selectWindowTitleClaims(claims)
  if (titleClaims.length === 0) {
    return null
  }
  let describedAny = false
  const resolved = titleClaims.map((claim, index) => {
    const label = describeClaim(claim, index)?.trim()
    if (label) {
      describedAny = true
      return label
    }
    return null
  })
  if (!describedAny) {
    return null
  }
  const labels: string[] = []
  for (let i = 0; i < titleClaims.length; i += 1) {
    const label = resolved[i] ?? fallbackForClaim?.(titleClaims[i])?.trim()
    if (label) {
      labels.push(label)
    }
  }
  return labels.length > 0 ? labels.join(', ') : null
}
