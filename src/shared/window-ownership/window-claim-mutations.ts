import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { splitWorktreeId } from '../worktree/id'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  claimedWorkspaceClaimsOf,
  isBotWindowClaims,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  isTabWindowClaims,
  isWorkspaceWindowClaims,
  parseWindowClaim,
  projectIdentityOf,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowClaims,
  type WorkspaceIdentity
} from './window-claims'

export type WindowClaimMutationResult = {
  readonly windows: readonly WindowClaims[]
  readonly windowsToClose: readonly string[]
  readonly affectedWindowKeys: readonly string[]
}

export type ItemGoneEvent =
  | {
      readonly kind: 'workspace'
      readonly hostId: ExecutionHostId
      readonly workspaceKey: string
      readonly instanceId?: string
    }
  | { readonly kind: 'project'; readonly hostId: ExecutionHostId; readonly repoId: string }
  | { readonly kind: 'bot'; readonly hostId: ExecutionHostId; readonly homeWorkspaceKey: string }

export type ClaimReconciliationRow = {
  readonly id: string
  readonly hostId?: ExecutionHostId
  readonly instanceId?: string
  readonly isArchived?: boolean
}

/** Whether a window left with `kept` closes: tab windows once empty (S4), multi-claim workspace/bot
 * windows once no non-floating claim remains, project windows once their primary claim drops. */
export function closesAfterDrop(
  claims: readonly WindowClaim[],
  kept: readonly WindowClaim[],
  primaryDropped: boolean
): boolean {
  if (kept.length === 0) {
    return true
  }
  if (isTabWindowClaims(claims)) {
    return false
  }
  if (isWorkspaceWindowClaims(claims) || isBotWindowClaims(claims)) {
    return !kept.some(isNonFloatingWindowClaim)
  }
  return primaryDropped
}

/** Ensure a surviving non-floating claim sits at index 0 whenever the previous primary dropped. */
export function promoteNonFloatingPrimary(kept: readonly WindowClaim[]): readonly WindowClaim[] {
  if (kept.length <= 1 || !isFloatingTerminalWindowClaim(kept[0])) {
    return kept
  }
  const nextPrimaryIndex = kept.findIndex(isNonFloatingWindowClaim)
  if (nextPrimaryIndex <= 0) {
    return kept
  }
  return [
    kept[nextPrimaryIndex],
    ...kept.slice(0, nextPrimaryIndex),
    ...kept.slice(nextPrimaryIndex + 1)
  ]
}

/** Filter claims across all windows, marking each window that the drop closes. */
export function filterWindowClaims(
  windows: readonly WindowClaims[],
  shouldDrop: (claim: WindowClaim, windowKey: string) => boolean
): WindowClaimMutationResult {
  const nextWindows: WindowClaims[] = []
  const windowsToClose: string[] = []
  const affectedWindowKeys: string[] = []
  for (const entry of windows) {
    let changed = false
    let primaryDropped = false
    const kept: WindowClaim[] = []
    for (let index = 0; index < entry.claims.length; index += 1) {
      const claim = entry.claims[index]
      if (shouldDrop(claim, entry.windowKey)) {
        changed = true
        if (index === 0) {
          primaryDropped = true
        }
      } else {
        kept.push(claim)
      }
    }
    if (!changed) {
      nextWindows.push(entry)
      continue
    }
    affectedWindowKeys.push(entry.windowKey)
    if (closesAfterDrop(entry.claims, kept, primaryDropped)) {
      windowsToClose.push(entry.windowKey)
    } else {
      nextWindows.push({ windowKey: entry.windowKey, claims: promoteNonFloatingPrimary(kept) })
    }
  }
  return { windows: nextWindows, windowsToClose, affectedWindowKeys }
}

/** Group claims go only to tab windows of their workspace (S3); workspace and bot windows hold
 * homogeneous multi-claim sets plus at most the floating terminal (W11); project windows hold one project. */
export function admitsClaim(claims: readonly WindowClaim[], claim: WindowClaim): boolean {
  if (claims.length === 0) {
    return true
  }
  if (claim.kind === 'group') {
    return isTabWindowClaims([...claims, claim])
  }
  if (isTabWindowClaims(claims)) {
    return false
  }
  if (isFloatingTerminalWindowClaim(claim)) {
    return true
  }
  if (claim.kind === 'bot') {
    return claims[0]?.kind === 'bot'
  }
  if (claims[0]?.kind === 'bot') {
    return false
  }
  if (claim.kind === 'workspace') {
    return claims[0]?.kind === 'workspace' && !isFloatingTerminalWindowClaim(claims[0])
  }
  return claims[0]?.kind === 'project' && claimItemIdentity(claims[0]) === claimItemIdentity(claim)
}

/** True when `existing` in another window conflicts with assigning `incoming` (same item, or a bot claim
 * evicting a workspace claim on the bot's home so a bot can never split across two windows — K1). */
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

/** Exclusively assign a claim to a non-main window, moving it out of any previous holder. */
export function assignWindowClaim(
  windows: readonly WindowClaims[],
  targetWindowKey: string,
  claim: WindowClaim
): WindowClaimMutationResult {
  if (!targetWindowKey || targetWindowKey === MAIN_WINDOW_KEY) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  const normalizedClaim = parseWindowClaim(claim)
  const targetEntry = windows.find((entry) => entry.windowKey === targetWindowKey)
  if (!normalizedClaim || !admitsClaim(targetEntry?.claims ?? [], normalizedClaim)) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  // K1 / B7: a workspace claim on a bot's home cannot coexist with the bot claim.
  if (
    normalizedClaim.kind === 'workspace' &&
    hasBotClaimOnWorkspace(windows, normalizedClaim.hostId, normalizedClaim.workspaceKey)
  ) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  const targetItemId = claimItemIdentity(normalizedClaim)
  const nextWindows: WindowClaims[] = []
  const windowsToClose: string[] = []
  const affected = new Set<string>()
  let targetExists = false

  for (const entry of windows) {
    if (entry.windowKey === targetWindowKey) {
      targetExists = true
      const existingIndex = entry.claims.findIndex((c) => claimItemIdentity(c) === targetItemId)
      const nextClaims =
        existingIndex === -1
          ? [...entry.claims, normalizedClaim]
          : entry.claims.map((c, idx) => (idx === existingIndex ? normalizedClaim : c))
      nextWindows.push({ windowKey: entry.windowKey, claims: nextClaims })
      affected.add(entry.windowKey)
      continue
    }
    const hasConflict = entry.claims.some((c) => claimConflictsWith(c, normalizedClaim))
    if (!hasConflict) {
      nextWindows.push(entry)
      continue
    }
    affected.add(entry.windowKey)
    const primaryDropped = claimConflictsWith(entry.claims[0], normalizedClaim)
    const kept = entry.claims.filter((c) => !claimConflictsWith(c, normalizedClaim))
    if (closesAfterDrop(entry.claims, kept, primaryDropped)) {
      windowsToClose.push(entry.windowKey)
    } else {
      nextWindows.push({ windowKey: entry.windowKey, claims: promoteNonFloatingPrimary(kept) })
    }
  }

  if (!targetExists) {
    nextWindows.push({ windowKey: targetWindowKey, claims: [normalizedClaim] })
    affected.add(targetWindowKey)
  }

  return { windows: nextWindows, windowsToClose, affectedWindowKeys: [...affected] }
}

/** Release all claims of a window, or one specific claim on it. */
export function releaseWindowClaims(
  windows: readonly WindowClaims[],
  windowKey: string,
  item?: WindowClaim
): WindowClaimMutationResult {
  const itemId = item ? claimItemIdentity(item) : null
  return filterWindowClaims(windows, (claim, ownerKey) => {
    if (ownerKey !== windowKey) {
      return false
    }
    return itemId === null || claimItemIdentity(claim) === itemId
  })
}

function claimWorkspaceKey(claim: Exclude<WindowClaim, { kind: 'project' }>): string {
  return claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey
}

/** Drop claims invalidated by a workspace disappearing/archiving, a repo being removed, or a bot going away. */
export function dropClaimsForItemGone(
  windows: readonly WindowClaims[],
  event: ItemGoneEvent
): WindowClaimMutationResult {
  if (event.kind === 'workspace') {
    const goneId = workspaceIdentityOf(event.hostId, event.workspaceKey)
    const liveInstanceId = claimedWorkspaceClaimsOf(windows).get(goneId)?.instanceId
    if (event.instanceId && liveInstanceId && liveInstanceId !== event.instanceId) {
      return { windows, windowsToClose: [], affectedWindowKeys: [] }
    }
    return filterWindowClaims(
      windows,
      (claim) =>
        claim.kind !== 'project' &&
        workspaceIdentityOf(claim.hostId, claimWorkspaceKey(claim)) === goneId
    )
  }
  if (event.kind === 'bot') {
    const goneId = workspaceIdentityOf(event.hostId, event.homeWorkspaceKey)
    return filterWindowClaims(
      windows,
      (claim) =>
        claim.kind === 'bot' && workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey) === goneId
    )
  }
  const goneProjectId = projectIdentityOf(event.hostId, event.repoId)
  return filterWindowClaims(windows, (claim) => {
    if (claim.kind === 'project') {
      return projectIdentityOf(claim.hostId, claim.repoId) === goneProjectId
    }
    if (claim.kind === 'bot') {
      return false
    }
    return (
      claim.hostId === event.hostId && splitWorktreeId(claim.workspaceKey)?.repoId === event.repoId
    )
  })
}

/** Drop every bot claim in one mutation (for example when Bots is turned off). */
export function dropAllBotClaims(windows: readonly WindowClaims[]): WindowClaimMutationResult {
  return filterWindowClaims(windows, (claim) => claim.kind === 'bot')
}

/** Drop claims contradicted by a known row: an archived workspace's, or a workspace claim whose row was
 * re-created with a new instanceId (its group claims drop with its layout's groups). */
export function pruneStaleClaimsForRows(
  windows: readonly WindowClaims[],
  rows: Iterable<ClaimReconciliationRow>
): WindowClaimMutationResult {
  const rowByIdentity = new Map<WorkspaceIdentity, ClaimReconciliationRow>()
  for (const row of rows) {
    const host = parseRoutableExecutionHostId(row.hostId)
    if (host) {
      rowByIdentity.set(workspaceIdentityOf(host.id, row.id), row)
    }
  }
  return filterWindowClaims(windows, (claim) => {
    if (claim.kind === 'project') {
      return false
    }
    const row = rowByIdentity.get(workspaceIdentityOf(claim.hostId, claimWorkspaceKey(claim)))
    if (!row) {
      return false
    }
    if (row.isArchived) {
      return true
    }
    return (
      claim.kind === 'workspace' &&
      claim.instanceId !== undefined &&
      row.instanceId !== undefined &&
      claim.instanceId !== row.instanceId
    )
  })
}
