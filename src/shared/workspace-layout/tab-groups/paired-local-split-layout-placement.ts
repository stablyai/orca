// Pure pending-placement resolution and tab relocation helpers for per-device paired split layouts.

import {
  sanitizeTabGroupLayoutNode,
  type PairedLocalSplitGroup,
  type PairedLocalSplitLayout
} from './paired-local-split-layout-codec'
import { findClosedGroupSuccessorId } from './tab-group-layout-tree'
import { collectTabGroupLayoutGroupIds, pruneTabGroupLayout } from './tab-group-moves'
import type { TabGroupLayoutNode } from './tab-types'

const DEFAULT_SPLIT_RATIO = 0.5

export type PairedLocalPendingTabPlacement = {
  groupId?: string
  /** Insert directly after this tab ID (or at index 0 when explicitly `null`). */
  afterTabId?: string | null
  index?: number
}

export function normalizePendingTabPlacement(
  value: string | PairedLocalPendingTabPlacement | undefined
): PairedLocalPendingTabPlacement | undefined {
  if (value === undefined) {
    return undefined
  }
  return typeof value === 'string' ? { groupId: value } : value
}

export function repairTreeForGroups(
  baseTree: TabGroupLayoutNode | null | undefined,
  groups: readonly PairedLocalSplitGroup[]
): TabGroupLayoutNode | undefined {
  if (groups.length === 0) {
    return undefined
  }
  const survivingIds = new Set(groups.map((group) => group.id))
  let tree = pruneTabGroupLayout(sanitizeTabGroupLayoutNode(baseTree), survivingIds)
  const renderedIds = collectTabGroupLayoutGroupIds(tree)
  for (const group of groups) {
    if (!renderedIds.has(group.id)) {
      const leaf: TabGroupLayoutNode = { type: 'leaf', groupId: group.id }
      tree = tree
        ? {
            type: 'split',
            direction: 'horizontal',
            first: tree,
            second: leaf,
            ratio: DEFAULT_SPLIT_RATIO
          }
        : leaf
      renderedIds.add(group.id)
    }
  }
  return tree ?? undefined
}

export function pickSurvivingActiveTab(
  originalOrder: readonly string[],
  survivingOrder: readonly string[],
  previousActive: string | null | undefined,
  recentTabIds: readonly string[]
): string | null {
  if (survivingOrder.length === 0) {
    return null
  }
  if (previousActive && survivingOrder.includes(previousActive)) {
    return previousActive
  }
  const lastRecent = recentTabIds.at(-1)
  if (lastRecent && survivingOrder.includes(lastRecent)) {
    return lastRecent
  }
  if (previousActive) {
    const oldIndex = originalOrder.indexOf(previousActive)
    if (oldIndex !== -1) {
      const survivingSet = new Set(survivingOrder)
      for (let i = oldIndex + 1; i < originalOrder.length; i += 1) {
        if (survivingSet.has(originalOrder[i]!)) {
          return originalOrder[i]!
        }
      }
      for (let i = oldIndex - 1; i >= 0; i -= 1) {
        if (survivingSet.has(originalOrder[i]!)) {
          return originalOrder[i]!
        }
      }
    }
  }
  return survivingOrder[0] ?? null
}

/** Resolve which local group an unplaced tab belongs to from its pending placement metadata. */
export function resolvePendingTargetGroupId(
  pref: PairedLocalPendingTabPlacement | undefined,
  workingOrder: readonly string[],
  workingById: ReadonlyMap<string, { tabIds: readonly string[] }>,
  activeTargetId: string
): string {
  if (pref?.groupId && workingById.has(pref.groupId)) {
    return pref.groupId
  }
  if (typeof pref?.afterTabId === 'string') {
    for (const groupId of workingOrder) {
      if (workingById.get(groupId)?.tabIds.includes(pref.afterTabId)) {
        return groupId
      }
    }
  }
  return activeTargetId
}

/** Compute insertion index inside `tabIds`, advancing per-anchor offsets so multi-tab inserts keep order. */
export function resolvePendingInsertIndex(
  tabIds: readonly string[],
  pref: PairedLocalPendingTabPlacement | undefined,
  anchorOffsets: Map<string, number>,
  groupId: string
): number {
  if (!pref) {
    return tabIds.length
  }
  if (pref.afterTabId === null) {
    const key = `${groupId}\0null`
    const offset = anchorOffsets.get(key) ?? 0
    anchorOffsets.set(key, offset + 1)
    return Math.min(offset, tabIds.length)
  }
  if (typeof pref.afterTabId === 'string') {
    const anchorIndex = tabIds.indexOf(pref.afterTabId)
    if (anchorIndex !== -1) {
      const key = `${groupId}\0after:${pref.afterTabId}`
      const offset = anchorOffsets.get(key) ?? 0
      anchorOffsets.set(key, offset + 1)
      return Math.min(anchorIndex + 1 + offset, tabIds.length)
    }
  }
  if (typeof pref.index === 'number' && Number.isFinite(pref.index)) {
    const key = `${groupId}\0idx:${pref.index}`
    const offset = anchorOffsets.get(key) ?? 0
    anchorOffsets.set(key, offset + 1)
    return Math.min(Math.max(pref.index + offset, 0), tabIds.length)
  }
  return tabIds.length
}

function updateRelocatedTargetGroup(
  group: PairedLocalSplitGroup,
  tabId: string,
  targetIndex: number | undefined,
  activate: boolean,
  afterTabId: string | null | undefined
): PairedLocalSplitGroup {
  const alreadyInGroup = group.tabIds.includes(tabId)
  const withoutTab = group.tabIds.filter((id) => id !== tabId)
  let effectiveIndex = targetIndex
  if (afterTabId === null) {
    effectiveIndex = 0
  } else if (typeof afterTabId === 'string' && afterTabId !== tabId) {
    const anchorIndex = withoutTab.indexOf(afterTabId)
    if (anchorIndex !== -1) {
      effectiveIndex = anchorIndex + 1
    }
  }
  let nextTabIds: string[]
  if (effectiveIndex === undefined && alreadyInGroup) {
    nextTabIds = [...group.tabIds]
  } else {
    const insertAt =
      effectiveIndex === undefined
        ? withoutTab.length
        : Math.min(Math.max(effectiveIndex, 0), withoutTab.length)
    nextTabIds = [...withoutTab]
    nextTabIds.splice(insertAt, 0, tabId)
  }
  const keepExistingActive =
    !activate && group.activeTabId && nextTabIds.includes(group.activeTabId)
  const activeTabId = keepExistingActive ? group.activeTabId : tabId
  const recentTabIds =
    activeTabId === tabId
      ? [
          ...(group.recentTabIds ?? []).filter((id) => id !== tabId && nextTabIds.includes(id)),
          tabId
        ]
      : (group.recentTabIds ?? []).filter((id) => nextTabIds.includes(id))
  return { id: group.id, tabIds: nextTabIds, activeTabId, recentTabIds }
}

function pruneRelocatedSourceGroup(
  group: PairedLocalSplitGroup,
  tabId: string
): PairedLocalSplitGroup | null {
  const survivingTabIds = group.tabIds.filter((id) => id !== tabId)
  if (survivingTabIds.length === 0) {
    return null
  }
  const survivingSet = new Set(survivingTabIds)
  const recentTabIds = (group.recentTabIds ?? []).filter((id) => survivingSet.has(id))
  const activeTabId = pickSurvivingActiveTab(
    group.tabIds,
    survivingTabIds,
    group.activeTabId,
    recentTabIds
  )
  return {
    id: group.id,
    tabIds: survivingTabIds,
    activeTabId,
    recentTabIds:
      activeTabId && !recentTabIds.includes(activeTabId)
        ? [...recentTabIds, activeTabId]
        : recentTabIds
  }
}

/**
 * Relocate an already-placed tab in a local split layout into `targetGroupId` (or the group holding
 * `options.afterTabId`), optionally at `options.afterTabId` / `targetIndex`, collapsing an emptied
 * non-sole source group and updating active selections. Pass `{ activate: false }` to preserve the
 * current active group and target group's active tab.
 */
export function relocateTabInLocalSplitLayout(
  localLayout: PairedLocalSplitLayout | null | undefined,
  tabId: string,
  targetGroupId: string | undefined,
  targetIndex?: number,
  now = Date.now(),
  options?: { activate?: boolean; afterTabId?: string | null }
): PairedLocalSplitLayout | null {
  if (!localLayout || !tabId) {
    return null
  }
  const afterTabId = options?.afterTabId
  const resolvedTargetGroupId =
    targetGroupId ??
    (typeof afterTabId === 'string'
      ? localLayout.groups.find((group) => group.tabIds.includes(afterTabId))?.id
      : undefined)
  if (!resolvedTargetGroupId) {
    return null
  }
  const activate = options?.activate ?? true
  const hasTarget = localLayout.groups.some((group) => group.id === resolvedTargetGroupId)
  const sourceIndex = localLayout.groups.findIndex((group) => group.tabIds.includes(tabId))
  if (!hasTarget || sourceIndex === -1) {
    return null
  }
  const nextGroups: PairedLocalSplitGroup[] = []
  for (const group of localLayout.groups) {
    if (group.id === resolvedTargetGroupId) {
      nextGroups.push(updateRelocatedTargetGroup(group, tabId, targetIndex, activate, afterTabId))
    } else if (!group.tabIds.includes(tabId)) {
      nextGroups.push(group)
    } else {
      const pruned = pruneRelocatedSourceGroup(group, tabId)
      if (pruned) {
        nextGroups.push(pruned)
      }
    }
  }
  const groupLayout = repairTreeForGroups(localLayout.groupLayout, nextGroups)
  const survivingIds = new Set(nextGroups.map((group) => group.id))
  const previousActive = localLayout.activeGroupId
  const successor =
    !activate && previousActive && !survivingIds.has(previousActive) && localLayout.groupLayout
      ? findClosedGroupSuccessorId(localLayout.groupLayout, previousActive)
      : null
  const activeGroupId = activate
    ? resolvedTargetGroupId
    : previousActive && survivingIds.has(previousActive)
      ? previousActive
      : successor && survivingIds.has(successor)
        ? successor
        : resolvedTargetGroupId
  return {
    groups: nextGroups,
    ...(groupLayout ? { groupLayout } : {}),
    activeGroupId,
    updatedAt: now
  }
}
