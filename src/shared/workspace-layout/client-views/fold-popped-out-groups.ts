import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
import type { CommandOf } from '../workspace-layout-command-types'
import type { WorkspaceLayout } from '../workspace-layout-model'
import { visibleGroupTree, type LayoutClientVisibility } from './workspace-layout-client-visibility'

export type PoppedOutGroupFold = {
  readonly groupId: string
  readonly returnTo: {
    readonly groupId: string
    readonly beforeTabId: string | null
  }
}

type GroupTabs = { id: string; tabIds: string[] }

function resolveValidFoldMap(
  groups: readonly { readonly id: string }[],
  folds: readonly PoppedOutGroupFold[]
): Map<string, PoppedOutGroupFold> {
  const groupIds = new Set(groups.map((group) => group.id))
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
  return foldById
}

function applyPendingFoldsToGroups(
  allGroups: readonly GroupTabs[],
  nextGroups: GroupTabs[],
  foldById: ReadonlyMap<string, PoppedOutGroupFold>
): void {
  const targetById = new Map(nextGroups.map((group) => [group.id, group]))
  const pending = allGroups.filter((group) => foldById.has(group.id))
  while (pending.length > 0) {
    const pendingTabsByTarget = new Map<string, Set<string>>()
    for (const group of pending) {
      const targetId = foldById.get(group.id)!.returnTo.groupId
      let set = pendingTabsByTarget.get(targetId)
      if (!set) {
        set = new Set()
        pendingTabsByTarget.set(targetId, set)
      }
      for (const tabId of group.tabIds) {
        set.add(tabId)
      }
    }
    const readyIdx = pending.findIndex((group) => {
      const fold = foldById.get(group.id)!
      const origin = targetById.get(fold.returnTo.groupId)
      const beforeTabId = fold.returnTo.beforeTabId
      if (!origin || beforeTabId === null || origin.tabIds.includes(beforeTabId)) {
        return true
      }
      return !pendingTabsByTarget.get(fold.returnTo.groupId)?.has(beforeTabId)
    })
    const [group] = pending.splice(Math.max(readyIdx, 0), 1)
    const fold = foldById.get(group.id)!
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
}

/** Fold host-local popped-out tab groups back into their origin strip for remote/non-window views. */
export function foldPoppedOutGroups(
  layout: PublishedWorkspaceLayout,
  folds: readonly PoppedOutGroupFold[]
): PublishedWorkspaceLayout {
  if (folds.length === 0 || layout.groups.length <= 1) {
    return layout
  }
  const foldById = resolveValidFoldMap(layout.groups, folds)
  if (foldById.size === 0) {
    return layout
  }
  const nextGroups: GroupTabs[] = layout.groups
    .filter((group) => !foldById.has(group.id))
    .map((group) => ({ id: group.id, tabIds: [...group.tabIds] }))
  applyPendingFoldsToGroups(
    layout.groups.map((group) => ({ id: group.id, tabIds: [...group.tabIds] })),
    nextGroups,
    foldById
  )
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

/** Rewrite a remote same-group reorder into canonical index + updated popped-out `returnTo` anchors. */
export function rewriteFoldedRemoteMoveTab(
  layout: Pick<WorkspaceLayout, 'groups'> & {
    readonly tabs: readonly Pick<WorkspaceLayout['tabs'][number], 'id' | 'kind'>[]
  },
  folds: readonly PoppedOutGroupFold[],
  command: CommandOf<'moveTab'>,
  visibility?: Pick<LayoutClientVisibility, 'tab'>
): {
  readonly command: CommandOf<'moveTab'>
  readonly returnToUpdates: ReadonlyMap<string, string | null>
  readonly expected: {
    readonly groupId: string
    readonly tabOrder: readonly string[]
    readonly foldedGroupTabs: ReadonlyMap<string, readonly string[]>
  }
} | null {
  if (folds.length === 0) {
    return null
  }
  const foldById = resolveValidFoldMap(layout.groups, folds)
  const origin = layout.groups.find((group) => group.id === command.toGroupId)
  if (!origin || !origin.tabOrder.includes(command.tabId)) {
    return null
  }
  const targetingOrigin = layout.groups.filter(
    (group) => foldById.get(group.id)?.returnTo.groupId === command.toGroupId
  )
  if (targetingOrigin.length === 0) {
    return null
  }
  const originGroup: GroupTabs = { id: origin.id, tabIds: [...origin.tabOrder] }
  applyPendingFoldsToGroups(
    targetingOrigin.map((group) => ({ id: group.id, tabIds: [...group.tabOrder] })),
    [originGroup],
    foldById
  )
  const withoutMoved = originGroup.tabIds.filter((id) => id !== command.tabId)
  const resolveSlot = (order: readonly string[]): number => {
    if (command.afterTabId === null) {
      return 0
    }
    if (typeof command.afterTabId === 'string') {
      const idx = order.indexOf(command.afterTabId)
      if (idx !== -1) {
        return idx + 1
      }
    }
    return Math.max(0, Math.min(command.index, order.length))
  }
  let insertAt: number
  if (visibility) {
    const visibleIds = new Set(layout.tabs.filter(visibility.tab).map((tab) => tab.id))
    const shown = withoutMoved.filter((id) => visibleIds.has(id))
    const nextVisible = shown[resolveSlot(shown)]
    insertAt = nextVisible === undefined ? withoutMoved.length : withoutMoved.indexOf(nextVisible)
  } else {
    insertAt = resolveSlot(withoutMoved)
  }
  const nextFoldedOrder = [...withoutMoved]
  nextFoldedOrder.splice(insertAt, 0, command.tabId)
  const canonicalSet = new Set(origin.tabOrder)
  const nextCanonical = nextFoldedOrder.filter((id) => canonicalSet.has(id))
  const canonicalIndex = nextCanonical.indexOf(command.tabId)
  const canonicalAfterTabId = canonicalIndex > 0 ? nextCanonical[canonicalIndex - 1]! : null
  const returnToUpdates = new Map<string, string | null>()
  const foldedGroupTabs = new Map<string, readonly string[]>()
  for (const group of targetingOrigin) {
    const fold = foldById.get(group.id)!
    foldedGroupTabs.set(group.id, [...group.tabOrder])
    const tabSet = new Set(group.tabOrder)
    const firstIdx = nextFoldedOrder.findIndex((id) => tabSet.has(id))
    if (firstIdx !== -1) {
      const nextBefore = nextFoldedOrder.slice(firstIdx + 1).find((id) => !tabSet.has(id)) ?? null
      if (nextBefore !== fold.returnTo.beforeTabId) {
        returnToUpdates.set(group.id, nextBefore)
      }
    }
  }
  return {
    command: { ...command, index: canonicalIndex, afterTabId: canonicalAfterTabId },
    returnToUpdates,
    expected: { groupId: origin.id, tabOrder: nextCanonical, foldedGroupTabs }
  }
}
