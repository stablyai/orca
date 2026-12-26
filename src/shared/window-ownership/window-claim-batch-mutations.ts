import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import { resolveWorkspaceLineageParents } from '../worktree/lineage/workspace-lineage-graph'
import type { Worktree } from '../worktree/types'
import { rowWorkspaceIdentity } from './lineage-cycle-anchors'
import type { ProjectMembershipInput, WorkspaceMembershipRoots } from './project-membership-roots'
import {
  indexClaimOwners,
  parentWindowKeyOfClaim,
  type ClaimOwnerIndex
} from './window-owner-resolution'
import {
  admitsClaim,
  closesAfterDrop,
  filterWindowClaims,
  promoteNonFloatingPrimary,
  upsertWindowClaims,
  type WindowClaimMutationResult
} from './window-claim-mutations'
import { botHomesOf, conflictsWithAnyOf } from './window-claim-conflicts'
import {
  MAIN_WINDOW_KEY,
  claimItemIdentity,
  isFloatingTerminalWindowClaim,
  isNonFloatingWindowClaim,
  parseWindowClaim,
  workspaceIdentityOf,
  type ClaimItemIdentity,
  type WindowClaim,
  type WindowClaims,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity,
  type WorkspaceWindowClaim
} from './window-claims'

export type DeduplicatedBatchClaims<T extends WindowClaim = WindowClaim> = {
  /** Topmost non-subsumed claims in caller order. */
  readonly claims: readonly T[]
  /** Subsumed descendant claims whose conflicting overrides in other windows must still be dropped. */
  readonly evictedClaims: readonly T[]
}

/**
 * Deduplicate a batch of workspace claims by identity and lineage subsumption: if both an ancestor
 * and descendant are selected, keep only the ancestor claim so the descendant follows by lineage,
 * and return the descendant in `evictedClaims` so any direct override in another window is dropped.
 */
export function deduplicateBatchWorkspaceClaims(
  claims: readonly WorkspaceWindowClaim[],
  input: ProjectMembershipInput
): DeduplicatedBatchClaims<WorkspaceWindowClaim> {
  const unique: WorkspaceWindowClaim[] = []
  const seenIds = new Set<ClaimItemIdentity>()
  const selectedWorkspaceIds = new Set<WorkspaceIdentity>()
  for (const claim of claims) {
    if (isFloatingTerminalWindowClaim(claim)) {
      continue
    }
    const itemId = claimItemIdentity(claim)
    if (seenIds.has(itemId)) {
      continue
    }
    seenIds.add(itemId)
    unique.push(claim)
    selectedWorkspaceIds.add(workspaceIdentityOf(claim.hostId, claim.workspaceKey))
  }
  if (unique.length <= 1) {
    return { claims: unique, evictedClaims: [] }
  }

  const rowsByIdentity = new Map<string, Worktree>()
  const rowKeyByWorkspaceId = new Map<WorkspaceIdentity, string>()
  for (const row of input.rows) {
    const key = getWorktreeHostIdentity(row)
    rowsByIdentity.set(key, row)
    const wsId = rowWorkspaceIdentity(row)
    if (wsId !== null && !rowKeyByWorkspaceId.has(wsId)) {
      rowKeyByWorkspaceId.set(wsId, key)
    }
  }
  if (rowsByIdentity.size === 0) {
    return { claims: unique, evictedClaims: [] }
  }

  const parentByIdentity = resolveWorkspaceLineageParents(
    input.lineageById ?? {},
    rowsByIdentity,
    input.crossStoreLineage,
    input.folderRecordOf
  )

  const roots: WorkspaceWindowClaim[] = []
  const evictedClaims: WorkspaceWindowClaim[] = []
  for (const claim of unique) {
    const selfWsId = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
    const startKey = rowKeyByWorkspaceId.get(selfWsId)
    let subsumed = false
    if (startKey !== undefined) {
      const visited = new Set<string>([startKey])
      let cursor = parentByIdentity.get(startKey)
      while (cursor) {
        const parentKey = getWorktreeHostIdentity(cursor)
        if (visited.has(parentKey)) {
          break
        }
        visited.add(parentKey)
        const parentWsId = rowWorkspaceIdentity(cursor)
        if (
          parentWsId !== null &&
          parentWsId !== selfWsId &&
          selectedWorkspaceIds.has(parentWsId)
        ) {
          subsumed = true
          break
        }
        cursor = parentByIdentity.get(parentKey)
      }
    }
    if (subsumed) {
      evictedClaims.push(claim)
    } else {
      roots.push(claim)
    }
  }
  return { claims: roots, evictedClaims }
}

/** Atomically assign multiple homogeneous claims to one non-main window, gathering them from any prior owners. */
export function assignWindowClaims(
  windows: readonly WindowClaims[],
  targetWindowKey: string,
  incomingClaims: readonly WindowClaim[],
  evictedClaims: readonly WindowClaim[] = []
): WindowClaimMutationResult {
  if (!targetWindowKey || targetWindowKey === MAIN_WINDOW_KEY || incomingClaims.length === 0) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  const normalized: WindowClaim[] = []
  const seen = new Set<ClaimItemIdentity>()
  for (const raw of incomingClaims) {
    const parsed = parseWindowClaim(raw)
    if (!parsed) {
      return { windows, windowsToClose: [], affectedWindowKeys: [] }
    }
    const id = claimItemIdentity(parsed)
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    normalized.push(parsed)
  }
  if (normalized.length === 0) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }

  const targetEntry = windows.find((entry) => entry.windowKey === targetWindowKey)
  const incomingBotHomes = botHomesOf(normalized)
  const claimedBotHomes = botHomesOf(windows.flatMap((entry) => entry.claims))
  const simulatedTarget: WindowClaim[] = [...(targetEntry?.claims ?? [])]
  const admittedKinds = new Set<string>()
  for (const claim of normalized) {
    // Once a bot or a workspace is admitted, adding more of its kind changes nothing for the next one.
    const kind =
      claim.kind === 'bot' || claim.kind === 'workspace'
        ? `${claim.kind}:${isFloatingTerminalWindowClaim(claim)}`
        : claimItemIdentity(claim)
    if (!admittedKinds.has(kind) && !admitsClaim(simulatedTarget, claim)) {
      return { windows, windowsToClose: [], affectedWindowKeys: [] }
    }
    admittedKinds.add(kind)
    if (claim.kind === 'workspace') {
      const home = workspaceIdentityOf(claim.hostId, claim.workspaceKey)
      if (incomingBotHomes.has(home) || claimedBotHomes.has(home)) {
        return { windows, windowsToClose: [], affectedWindowKeys: [] }
      }
    }
    simulatedTarget.push(claim)
  }

  const allEvictions: WindowClaim[] = [...normalized]
  for (const raw of evictedClaims) {
    const parsed = parseWindowClaim(raw)
    if (parsed) {
      allEvictions.push(parsed)
    }
  }

  const conflictsWithBatch = conflictsWithAnyOf(allEvictions)

  const nextWindows: WindowClaims[] = []
  const windowsToClose: string[] = []
  const affected = new Set<string>()
  let targetExists = false

  for (const entry of windows) {
    if (entry.windowKey === targetWindowKey) {
      targetExists = true
      nextWindows.push({
        windowKey: entry.windowKey,
        claims: upsertWindowClaims(entry.claims, normalized)
      })
      affected.add(entry.windowKey)
      continue
    }

    const hasConflict = entry.claims.some(conflictsWithBatch)
    if (!hasConflict) {
      nextWindows.push(entry)
      continue
    }
    affected.add(entry.windowKey)
    const primaryDropped = conflictsWithBatch(entry.claims[0])
    const kept = entry.claims.filter((c) => !conflictsWithBatch(c))
    if (closesAfterDrop(entry.claims, kept, primaryDropped)) {
      windowsToClose.push(entry.windowKey)
    } else {
      nextWindows.push({ windowKey: entry.windowKey, claims: promoteNonFloatingPrimary(kept) })
    }
  }

  if (!targetExists) {
    nextWindows.push({ windowKey: targetWindowKey, claims: normalized })
    affected.add(targetWindowKey)
  }

  return { windows: nextWindows, windowsToClose, affectedWindowKeys: [...affected] }
}

/** Atomically release matching claims across every secondary window that holds them. */
export function releaseWindowClaimItems(
  windows: readonly WindowClaims[],
  items: readonly WindowClaim[]
): WindowClaimMutationResult {
  const itemIds = new Set<ClaimItemIdentity>()
  for (const raw of items) {
    const parsed = parseWindowClaim(raw)
    if (parsed) {
      itemIds.add(claimItemIdentity(parsed))
    }
  }
  if (itemIds.size === 0) {
    return { windows, windowsToClose: [], affectedWindowKeys: [] }
  }
  return filterWindowClaims(windows, (claim) => itemIds.has(claimItemIdentity(claim)))
}

/** Shared enclosing parent window when every non-floating workspace claim resolves to the same parent, else undefined. */
export function sharedParentWindowKeyOfClaims(
  claims: readonly WindowClaim[],
  windowClaims: readonly WindowClaims[],
  membershipRoots: WorkspaceMembershipRoots,
  selfWindowKey?: string
): string | undefined {
  let owners: ClaimOwnerIndex | undefined
  let shared: string | undefined
  for (const claim of claims) {
    if (isFloatingTerminalWindowClaim(claim)) {
      continue
    }
    if (claim.kind !== 'workspace') {
      return undefined
    }
    owners ??= indexClaimOwners(windowClaims)
    const parent = parentWindowKeyOfClaim(claim, owners, membershipRoots, selfWindowKey)
    if (!parent) {
      return undefined
    }
    if (shared === undefined) {
      shared = parent
    } else if (shared !== parent) {
      return undefined
    }
  }
  return shared
}

/** Which selected claims other windows already hold, and the one window holding exactly them, for bulk window menus. */
export function poppedBatchClaims<Claim extends WindowClaim>(
  snapshot: WindowOwnershipSnapshot,
  eligibleClaims: readonly Claim[],
  thisWindowKey: string
): {
  readonly poppedDirectClaims: Claim[]
  readonly allEligiblePopped: boolean
  readonly soleTargetWindowKey: string | null
} {
  const directOwnerByItemId = new Map<ClaimItemIdentity, string>()
  const nonFloatingClaimIdsByWindow = new Map<string, Set<ClaimItemIdentity>>()
  for (const entry of snapshot.claims) {
    if (!entry.windowKey || entry.windowKey === MAIN_WINDOW_KEY) {
      continue
    }
    const ids = new Set<ClaimItemIdentity>()
    for (const claim of entry.claims) {
      if (!isNonFloatingWindowClaim(claim)) {
        continue
      }
      const id = claimItemIdentity(claim)
      ids.add(id)
      if (!directOwnerByItemId.has(id)) {
        directOwnerByItemId.set(id, entry.windowKey)
      }
    }
    nonFloatingClaimIdsByWindow.set(entry.windowKey, ids)
  }

  const poppedDirectClaims: Claim[] = []
  const directOwnerWindows = new Set<string>()
  for (const claim of eligibleClaims) {
    const owner = directOwnerByItemId.get(claimItemIdentity(claim))
    if (owner && owner !== MAIN_WINDOW_KEY) {
      poppedDirectClaims.push(claim)
      directOwnerWindows.add(owner)
    }
  }

  const allEligiblePopped =
    eligibleClaims.length > 0 && poppedDirectClaims.length === eligibleClaims.length
  let soleTargetWindowKey: string | null = null
  if (allEligiblePopped && directOwnerWindows.size === 1) {
    const onlyOwner = directOwnerWindows.values().next().value
    if (onlyOwner && onlyOwner !== thisWindowKey) {
      const windowIds = nonFloatingClaimIdsByWindow.get(onlyOwner)
      if (windowIds && windowIds.size === eligibleClaims.length) {
        soleTargetWindowKey = onlyOwner
      }
    }
  }
  return { poppedDirectClaims, allEligiblePopped, soleTargetWindowKey }
}
