import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
import { visibleGroupTree } from './workspace-layout-client-visibility'

export type PoppedOutGroupFold = {
  readonly groupId: string
  readonly returnTo: {
    readonly groupId: string
    readonly beforeTabId: string | null
  }
}

/** Fold host-local popped-out tab groups back into their origin strip for remote/non-window views. */
export function foldPoppedOutGroups(
  layout: PublishedWorkspaceLayout,
  folds: readonly PoppedOutGroupFold[]
): PublishedWorkspaceLayout {
  if (folds.length === 0 || layout.groups.length <= 1) {
    return layout
  }
  const groupIds = new Set(layout.groups.map((group) => group.id))
  const foldById = new Map<string, PoppedOutGroupFold>()
  for (const fold of folds) {
    if (
      fold.groupId !== fold.returnTo.groupId &&
      groupIds.has(fold.groupId) &&
      groupIds.has(fold.returnTo.groupId) &&
      !foldById.has(fold.groupId)
    ) {
      foldById.set(fold.groupId, fold)
    }
  }
  // Drop chained or cyclic folds together so tabs cannot vanish or fold into a peer.
  let toDrop = [...foldById]
    .filter(([, fold]) => foldById.has(fold.returnTo.groupId))
    .map(([groupId]) => groupId)
  while (toDrop.length > 0) {
    for (const groupId of toDrop) {
      foldById.delete(groupId)
    }
    toDrop = [...foldById]
      .filter(([, fold]) => foldById.has(fold.returnTo.groupId))
      .map(([groupId]) => groupId)
  }
  if (foldById.size === 0) {
    return layout
  }
  const nextGroups = layout.groups
    .filter((group) => !foldById.has(group.id))
    .map((group) => ({ id: group.id, tabIds: [...group.tabIds] }))
  const targetById = new Map(nextGroups.map((group) => [group.id, group]))
  for (const group of layout.groups) {
    const fold = foldById.get(group.id)
    if (!fold) {
      continue
    }
    const origin = targetById.get(fold.returnTo.groupId)
    if (!origin) {
      continue
    }
    const toInsert = group.tabIds.filter((id) => !origin.tabIds.includes(id))
    const before =
      fold.returnTo.beforeTabId === null ? -1 : origin.tabIds.indexOf(fold.returnTo.beforeTabId)
    const insertAt = before === -1 ? origin.tabIds.length : before
    origin.tabIds.splice(insertAt, 0, ...toInsert)
  }
  const orderedIds = nextGroups.flatMap((group) => group.tabIds)
  const tabById = new Map(layout.tabs.map((tab) => [tab.id, tab]))
  const placed = new Set<string>()
  const nextTabs = orderedIds.flatMap((id) => {
    const tab = tabById.get(id)
    if (!tab || placed.has(id)) {
      return []
    }
    placed.add(id)
    return [tab]
  })
  for (const tab of layout.tabs) {
    if (!placed.has(tab.id)) {
      nextTabs.push(tab)
    }
  }
  const groupLayout = visibleGroupTree(
    layout.groupLayout,
    new Set(nextGroups.map((group) => group.id))
  )
  const { groupLayout: _dropGroupLayout, ...rest } = layout
  return {
    ...rest,
    groups: nextGroups,
    ...(groupLayout ? { groupLayout } : {}),
    tabs: nextTabs
  }
}
