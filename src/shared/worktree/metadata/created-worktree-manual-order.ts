import { getLineagePlacementRows } from '../../sidebar-list/lineage/worktree-lineage-placement'
import {
  compareCodePoints,
  createSidebarTextComparator
} from '../../sidebar-list/sorting/text-order'
import { getWorktreePathBasenameFromId, worktreeIdentityKey } from '../id'

const MANUAL_ORDER_STRIDE = 1000

export type ManualOrderSiblingRow = {
  id: string
  isMainWorktree: boolean
  isPinned?: boolean
  isArchived?: boolean
  manualOrder?: number
  sortOrder?: number
  parentWorktreeId?: string | null
  /** Sidebar tie-break label (`getWorktreeSortLabel`); falls back to path basename / id when omitted. */
  sortLabel?: string
  /** Sidebar tie-break identity (`getWorktreeHostIdentity`); falls back to `id` when omitted. */
  sortIdentity?: string
}

export type ManualOrderRankUpdate = {
  worktreeId: string
  manualOrder: number
  /** The rank observed when planning (`null` if unset); lets clients skip stale merges after a user reorder. */
  previousManualOrder?: number | null
}

export type CreatedWorktreeManualOrderPlan = {
  manualOrder: number
  companionUpdates: readonly ManualOrderRankUpdate[]
}

/** Client hint asking the host to plan and commit Manual-sort below-anchor placement atomically. */
export type CreatedWorktreeManualOrderPlacement = {
  anchorWorktreeId?: string | null
}

type RankedSibling = {
  id: string
  identityKey: string
  isMainWorktree: boolean
  rank: number
  rawManualOrder?: number
  label: string
  identity: string
}

function finiteRank(row: Pick<ManualOrderSiblingRow, 'manualOrder' | 'sortOrder'>): number | null {
  if (typeof row.manualOrder === 'number' && Number.isFinite(row.manualOrder)) {
    return row.manualOrder
  }
  if (typeof row.sortOrder === 'number' && Number.isFinite(row.sortOrder)) {
    return row.sortOrder
  }
  return null
}

function buildLineageChildren(
  siblings: readonly ManualOrderSiblingRow[]
): Map<string, ManualOrderSiblingRow[]> {
  const rowByKey = new Map<string, ManualOrderSiblingRow>()
  for (const row of siblings) {
    const key = worktreeIdentityKey(row.id)
    if (!rowByKey.has(key)) {
      rowByKey.set(key, row)
    }
  }
  const childrenByParentKey = new Map<string, ManualOrderSiblingRow[]>()
  for (const row of siblings) {
    if (!row.parentWorktreeId) {
      continue
    }
    const rowKey = worktreeIdentityKey(row.id)
    const parentKey = worktreeIdentityKey(row.parentWorktreeId)
    if (parentKey === rowKey || !rowByKey.has(parentKey)) {
      continue
    }
    const children = childrenByParentKey.get(parentKey)
    if (children) {
      children.push(row)
    } else {
      childrenByParentKey.set(parentKey, [row])
    }
  }
  return childrenByParentKey
}

/** Plans the manualOrder for a newly created top-level workspace in Manual sort.
 * Inserts directly below `anchorWorktreeId` (or below the project's top-ranked main workspace)
 * instead of stamping `now` above everything. */
export function planCreatedWorktreeManualOrder(args: {
  siblings: readonly ManualOrderSiblingRow[]
  anchorWorktreeId?: string | null
  now: number
  showPinnedWorktreesInGroups?: boolean
}): CreatedWorktreeManualOrderPlan {
  const visibleRows = args.siblings.filter((row) => !row.isArchived)
  // Classify pinned + natural lineage before excluding pinned rows so unpinned children of
  // pinned ancestors stay in the pinned section instead of appearing as top-level natural rows.
  const placement = getLineagePlacementRows({
    rows: visibleRows,
    childrenByParentIdentity: buildLineageChildren(args.siblings),
    identityOf: (row) => worktreeIdentityKey(row.id),
    isPinned: (row) => row.isPinned === true,
    duplicatePinned: args.showPinnedWorktreesInGroups === true
  })

  const topLevelRanked: RankedSibling[] = []
  for (const row of placement.natural) {
    const identityKey = worktreeIdentityKey(row.id)
    if (placement.displayRootByIdentity.has(identityKey)) {
      continue
    }
    const rank = finiteRank(row)
    if (rank === null) {
      continue
    }
    topLevelRanked.push({
      id: row.id,
      identityKey,
      isMainWorktree: row.isMainWorktree,
      rank,
      rawManualOrder: row.manualOrder,
      label: row.sortLabel ?? getWorktreePathBasenameFromId(row.id) ?? row.id,
      identity: row.sortIdentity ?? row.id
    })
  }
  if (topLevelRanked.length === 0) {
    return { manualOrder: args.now, companionUpdates: [] }
  }

  const compareText = createSidebarTextComparator()
  topLevelRanked.sort(
    (left, right) =>
      (left.rank > right.rank ? -1 : left.rank < right.rank ? 1 : 0) ||
      compareText(left.label, right.label) ||
      compareCodePoints(left.identity, right.identity)
  )

  let resolvedAnchorKey: string | null = null
  if (args.anchorWorktreeId) {
    const requestedKey = worktreeIdentityKey(args.anchorWorktreeId)
    const matchedNatural = placement.natural.find(
      (row) => worktreeIdentityKey(row.id) === requestedKey
    )
    if (matchedNatural) {
      const displayRoot = placement.displayRootByIdentity.get(requestedKey) ?? matchedNatural
      resolvedAnchorKey = worktreeIdentityKey(displayRoot.id)
    }
  }
  let anchorIndex = -1
  if (resolvedAnchorKey) {
    anchorIndex = topLevelRanked.findIndex((row) => row.identityKey === resolvedAnchorKey)
  }
  if (anchorIndex === -1 && topLevelRanked[0]!.isMainWorktree) {
    anchorIndex = 0
  }
  if (anchorIndex === -1) {
    const topRank = topLevelRanked[0]!.rank
    return {
      manualOrder: Math.max(args.now, topRank + MANUAL_ORDER_STRIDE),
      companionUpdates: []
    }
  }

  const anchor = topLevelRanked[anchorIndex]!
  const after = topLevelRanked[anchorIndex + 1]
  if (!after) {
    return {
      manualOrder: anchor.rank - MANUAL_ORDER_STRIDE,
      companionUpdates: []
    }
  }

  const gap = anchor.rank - after.rank
  if (gap > 1) {
    const midpoint = after.rank + gap / 2
    if (midpoint < anchor.rank && midpoint > after.rank) {
      return { manualOrder: midpoint, companionUpdates: [] }
    }
  }

  // Anchor sits at index 0: bump only the anchor upward to reopen a full stride in O(1) writes.
  if (anchorIndex === 0) {
    const nextAnchorRank = Math.max(args.now, anchor.rank + 2 * MANUAL_ORDER_STRIDE)
    return {
      manualOrder: nextAnchorRank - MANUAL_ORDER_STRIDE,
      companionUpdates: [
        {
          worktreeId: anchor.id,
          manualOrder: nextAnchorRank,
          previousManualOrder: anchor.rawManualOrder ?? null
        }
      ]
    }
  }

  // Gap collapsed below a mid-list anchor: reindex this repo's top-level rows with fresh strides.
  const base = Math.max(args.now, topLevelRanked[0]!.rank + MANUAL_ORDER_STRIDE)
  const companionUpdates: ManualOrderRankUpdate[] = []
  for (let index = 0; index < topLevelRanked.length; index += 1) {
    const row = topLevelRanked[index]!
    const slot = index <= anchorIndex ? index : index + 1
    companionUpdates.push({
      worktreeId: row.id,
      manualOrder: base - slot * MANUAL_ORDER_STRIDE,
      previousManualOrder: row.rawManualOrder ?? null
    })
  }
  return {
    manualOrder: base - (anchorIndex + 1) * MANUAL_ORDER_STRIDE,
    companionUpdates
  }
}
