import { worktreeIdsEqual } from '../id'

const MANUAL_ORDER_STRIDE = 1000

export type ManualOrderSiblingRow = {
  id: string
  isMainWorktree: boolean
  isPinned?: boolean
  isArchived?: boolean
  manualOrder?: number
  sortOrder?: number
  parentWorktreeId?: string | null
}

export type ManualOrderRankUpdate = {
  worktreeId: string
  manualOrder: number
}

export type CreatedWorktreeManualOrderPlan = {
  manualOrder: number
  companionUpdates: readonly ManualOrderRankUpdate[]
}

type RankedSibling = {
  id: string
  isMainWorktree: boolean
  rank: number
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

function findMatchingRow(
  rows: readonly ManualOrderSiblingRow[],
  worktreeId: string
): ManualOrderSiblingRow | undefined {
  return rows.find((row) => row.id === worktreeId || worktreeIdsEqual(row.id, worktreeId))
}

/** Walks same-repo lineage links to the top-level root; breaks on cycles. */
function resolveTopLevelAncestorId(
  rows: readonly ManualOrderSiblingRow[],
  startId: string
): string | null {
  let current = findMatchingRow(rows, startId)
  if (!current) {
    return null
  }
  const visited = new Set<string>([current.id])
  while (current.parentWorktreeId) {
    const parent = findMatchingRow(rows, current.parentWorktreeId)
    if (!parent || visited.has(parent.id)) {
      break
    }
    visited.add(parent.id)
    current = parent
  }
  return current.id
}

function isNestedUnderVisibleSibling(
  rows: readonly ManualOrderSiblingRow[],
  row: ManualOrderSiblingRow
): boolean {
  if (!row.parentWorktreeId) {
    return false
  }
  const parent = findMatchingRow(rows, row.parentWorktreeId)
  if (!parent || parent.id === row.id) {
    return false
  }
  // Treat cycles as top-level so cyclic metadata cannot hide an entire chain.
  const visited = new Set<string>([row.id])
  let cursor: ManualOrderSiblingRow | undefined = parent
  while (cursor) {
    if (visited.has(cursor.id)) {
      return false
    }
    visited.add(cursor.id)
    cursor = cursor.parentWorktreeId ? findMatchingRow(rows, cursor.parentWorktreeId) : undefined
  }
  return true
}

/** Plans the manualOrder for a newly created top-level workspace in Manual sort.
 * Inserts directly below `anchorWorktreeId` (or below the project's top-ranked main workspace)
 * instead of stamping `now` above everything. */
export function planCreatedWorktreeManualOrder(args: {
  siblings: readonly ManualOrderSiblingRow[]
  anchorWorktreeId?: string | null
  now: number
}): CreatedWorktreeManualOrderPlan {
  const activeRows = args.siblings.filter((row) => !row.isArchived && !row.isPinned)
  const topLevelRanked: RankedSibling[] = []
  for (const row of activeRows) {
    if (isNestedUnderVisibleSibling(activeRows, row)) {
      continue
    }
    const rank = finiteRank(row)
    if (rank === null) {
      continue
    }
    topLevelRanked.push({ id: row.id, isMainWorktree: row.isMainWorktree, rank })
  }
  if (topLevelRanked.length === 0) {
    return { manualOrder: args.now, companionUpdates: [] }
  }

  topLevelRanked.sort(
    (left, right) =>
      right.rank - left.rank ||
      Number(right.isMainWorktree) - Number(left.isMainWorktree) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  )

  const resolvedAnchorId = args.anchorWorktreeId
    ? resolveTopLevelAncestorId(activeRows, args.anchorWorktreeId)
    : null
  let anchorIndex = -1
  if (resolvedAnchorId) {
    anchorIndex = topLevelRanked.findIndex((row) => row.id === resolvedAnchorId)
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
      companionUpdates: [{ worktreeId: anchor.id, manualOrder: nextAnchorRank }]
    }
  }

  // Gap collapsed below a mid-list anchor: reindex this repo's top-level rows with fresh strides.
  const base = Math.max(args.now, topLevelRanked[0]!.rank + MANUAL_ORDER_STRIDE)
  const companionUpdates: ManualOrderRankUpdate[] = []
  for (let index = 0; index < topLevelRanked.length; index += 1) {
    const slot = index <= anchorIndex ? index : index + 1
    companionUpdates.push({
      worktreeId: topLevelRanked[index]!.id,
      manualOrder: base - slot * MANUAL_ORDER_STRIDE
    })
  }
  return {
    manualOrder: base - (anchorIndex + 1) * MANUAL_ORDER_STRIDE,
    companionUpdates
  }
}
