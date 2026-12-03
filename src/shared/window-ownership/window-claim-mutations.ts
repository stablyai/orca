import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { splitWorktreeId } from '../worktree/id'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isStage1WindowClaim,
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
  | { readonly kind: 'workspace'; readonly hostId: ExecutionHostId; readonly workspaceKey: string }
  | { readonly kind: 'project'; readonly hostId: ExecutionHostId; readonly repoId: string }

export type ClaimReconciliationRow = {
  readonly id: string
  readonly hostId?: ExecutionHostId
  readonly instanceId?: string
  readonly isArchived?: boolean
}

/** Filter claims across all windows; any window whose primary claim drops is marked to close. */
function filterWindowClaims(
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
    if (primaryDropped || kept.length === 0) {
      windowsToClose.push(entry.windowKey)
    } else {
      nextWindows.push({ windowKey: entry.windowKey, claims: kept })
    }
  }
  return { windows: nextWindows, windowsToClose, affectedWindowKeys }
}

/** Exclusively assign a stage-1 claim to a non-main window, moving it out of any previous holder. */
export function assignWindowClaim(
  windows: readonly WindowClaims[],
  targetWindowKey: string,
  claim: WindowClaim
): WindowClaimMutationResult {
  if (!targetWindowKey || targetWindowKey === MAIN_WINDOW_KEY) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  const normalizedClaim = parseWindowClaim(claim)
  if (!normalizedClaim || !isStage1WindowClaim(normalizedClaim)) {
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
    const existingIndex = entry.claims.findIndex((c) => claimItemIdentity(c) === targetItemId)
    if (existingIndex === -1) {
      nextWindows.push(entry)
      continue
    }
    affected.add(entry.windowKey)
    const kept = entry.claims.filter((_, idx) => idx !== existingIndex)
    if (existingIndex === 0 || kept.length === 0) {
      windowsToClose.push(entry.windowKey)
    } else {
      nextWindows.push({ windowKey: entry.windowKey, claims: kept })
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

/** Drop claims invalidated by a workspace disappearing/archiving or a repo being removed. */
export function dropClaimsForItemGone(
  windows: readonly WindowClaims[],
  event: ItemGoneEvent
): WindowClaimMutationResult {
  if (event.kind === 'workspace') {
    const goneId = workspaceIdentityOf(event.hostId, event.workspaceKey)
    return filterWindowClaims(
      windows,
      (claim) =>
        claim.kind === 'workspace' &&
        workspaceIdentityOf(claim.hostId, claim.workspaceKey) === goneId
    )
  }
  const goneProjectId = projectIdentityOf(event.hostId, event.repoId)
  return filterWindowClaims(windows, (claim) => {
    if (claim.kind === 'project') {
      return projectIdentityOf(claim.hostId, claim.repoId) === goneProjectId
    }
    if (claim.kind === 'workspace') {
      return (
        claim.hostId === event.hostId &&
        splitWorktreeId(claim.workspaceKey)?.repoId === event.repoId
      )
    }
    return false
  })
}

/** Drop workspace claims contradicted by a known row (archived or re-created with a new instanceId). */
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
    if (claim.kind !== 'workspace') {
      return false
    }
    const row = rowByIdentity.get(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
    if (!row) {
      return false
    }
    if (row.isArchived) {
      return true
    }
    return (
      claim.instanceId !== undefined &&
      row.instanceId !== undefined &&
      claim.instanceId !== row.instanceId
    )
  })
}
