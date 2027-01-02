// Pure per-device split-layout reconciliation for paired-server workspaces.

import { isWslOrcadEnvironmentId } from '../../remote-runtime/wsl-hosts/wsl-host-environment-id'
import type { GlobalSettings } from '../../settings/global-settings-types'
import { isPersonWorkspaceKey } from '../../workspace/identity/person-workspace-key'
import type { DesktopLayoutView } from '../persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
import {
  sanitizeTabGroupLayoutNode,
  type PairedLocalSplitGroup,
  type PairedLocalSplitLayout
} from './paired-local-split-layout-codec'
import { findClosedGroupSuccessorId } from './tab-group-layout-tree'
import { collectTabGroupLayoutGroupIds, pruneTabGroupLayout } from './tab-group-moves'
import type { TabGroupLayoutNode } from './tab-types'

const DEFAULT_SPLIT_RATIO = 0.5

type RemoteSplitLayoutInput = {
  groups: readonly { id: string; tabIds: readonly string[] }[]
  groupLayout?: TabGroupLayoutNode
  tabIds?: readonly string[]
  activeGroupId?: string | null
}

type ReconcileRemoteTabsOptions = {
  fallbackActiveGroupId?: string | null
  reservedEmptyGroupIds?: ReadonlySet<string>
  preferredGroupIdByTabId?: ReadonlyMap<string, string>
}

type ReconciledLocalSplitLayout = {
  groups: PairedLocalSplitGroup[]
  groupLayout?: TabGroupLayoutNode
  activeGroupId: string | null
}

/** Whether a workspace on `environmentId` keeps its split tab-group layout local to this computer. */
export function isSeparatePairedSplitLayoutWorkspace(
  settings: Partial<Pick<GlobalSettings, 'keepPairedSplitLayoutSeparate'>> | null | undefined,
  environmentId: string | null | undefined,
  worktreeId?: string | null
): boolean {
  const trimmed = environmentId?.trim()
  return (
    settings?.keepPairedSplitLayoutSeparate === true &&
    Boolean(trimmed) &&
    !isWslOrcadEnvironmentId(trimmed!) &&
    !isPersonWorkspaceKey(worktreeId)
  )
}

function canonicalRemoteTabIds(remote: RemoteSplitLayoutInput): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []
  const push = (id: string): void => {
    if (id.length > 0 && !seen.has(id)) {
      seen.add(id)
      ordered.push(id)
    }
  }
  for (const group of remote.groups) {
    for (const id of group.tabIds) {
      push(id)
    }
  }
  for (const id of remote.tabIds ?? []) {
    push(id)
  }
  return ordered
}

function repairTreeForGroups(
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

function pickSurvivingActiveTab(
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

function normalizeRemoteFallback(remote: RemoteSplitLayoutInput): ReconciledLocalSplitLayout {
  const validTabIds = canonicalRemoteTabIds(remote)
  const placed = new Set<string>()
  const groups: PairedLocalSplitGroup[] = []
  const seenGroups = new Set<string>()
  for (const group of remote.groups) {
    if (!group.id || seenGroups.has(group.id)) {
      continue
    }
    seenGroups.add(group.id)
    const tabIds = group.tabIds.filter((id) => {
      if (placed.has(id)) {
        return false
      }
      placed.add(id)
      return true
    })
    groups.push({
      id: group.id,
      tabIds,
      activeTabId: tabIds[0] ?? null,
      recentTabIds: tabIds[0] ? [tabIds[0]] : []
    })
  }
  const unplaced = validTabIds.filter((id) => !placed.has(id))
  if (unplaced.length > 0) {
    const first = groups[0]
    if (first) {
      first.tabIds = [...first.tabIds, ...unplaced]
      first.activeTabId ??= unplaced[0] ?? null
    } else {
      groups.push({
        id: 'group-default',
        tabIds: unplaced,
        activeTabId: unplaced[0] ?? null,
        recentTabIds: unplaced[0] ? [unplaced[0]] : []
      })
    }
  }
  const groupLayout = repairTreeForGroups(remote.groupLayout, groups)
  const activeGroupId =
    remote.activeGroupId && seenGroups.has(remote.activeGroupId)
      ? remote.activeGroupId
      : (groups[0]?.id ?? null)
  return { groups, ...(groupLayout ? { groupLayout } : {}), activeGroupId }
}

/**
 * Reconcile the paired host's canonical tab set into this computer's local split layout.
 * Preserves local split tree, group sizes, and tab-to-group placement; adds new remote tabs into
 * the local active group (or preferred local target group); removes vanished tabs and collapses
 * emptied secondary split groups cleanly.
 */
export function reconcileRemoteTabsIntoLocalSplitLayout(
  localLayout: PairedLocalSplitLayout | null | undefined,
  remoteLayout: RemoteSplitLayoutInput,
  options: ReconcileRemoteTabsOptions = {}
): ReconciledLocalSplitLayout {
  if (!localLayout || localLayout.groups.length === 0) {
    return normalizeRemoteFallback(remoteLayout)
  }
  const remoteTabIds = canonicalRemoteTabIds(remoteLayout)
  const validTabSet = new Set(remoteTabIds)
  const reservedEmpty = options.reservedEmptyGroupIds ?? new Set<string>()
  const preferredGroups = options.preferredGroupIdByTabId
  const sanitizedLocalTree = sanitizeTabGroupLayoutNode(localLayout.groupLayout)

  const placedTabIds = new Set<string>()
  const workingById = new Map<
    string,
    {
      original: PairedLocalSplitGroup
      tabIds: string[]
    }
  >()
  const workingOrder: string[] = []

  for (const group of localLayout.groups) {
    if (!group.id || workingById.has(group.id)) {
      continue
    }
    const keptTabIds = group.tabIds.filter((id) => {
      if (!validTabSet.has(id) || placedTabIds.has(id)) {
        return false
      }
      placedTabIds.add(id)
      return true
    })
    workingById.set(group.id, { original: group, tabIds: keptTabIds })
    workingOrder.push(group.id)
  }

  if (workingOrder.length === 0) {
    return normalizeRemoteFallback(remoteLayout)
  }

  const preferredActive =
    options.fallbackActiveGroupId && workingById.has(options.fallbackActiveGroupId)
      ? options.fallbackActiveGroupId
      : localLayout.activeGroupId && workingById.has(localLayout.activeGroupId)
        ? localLayout.activeGroupId
        : null
  const activeTargetId =
    preferredActive ??
    workingOrder.find((id) => (workingById.get(id)?.tabIds.length ?? 0) > 0) ??
    workingOrder[0]!

  for (const tabId of remoteTabIds) {
    if (placedTabIds.has(tabId)) {
      continue
    }
    const requestedGroupId = preferredGroups?.get(tabId)
    const targetId =
      requestedGroupId && workingById.has(requestedGroupId) ? requestedGroupId : activeTargetId
    workingById.get(targetId)!.tabIds.push(tabId)
    placedTabIds.add(tabId)
  }

  let survivingGroups: PairedLocalSplitGroup[] = []
  for (const groupId of workingOrder) {
    const entry = workingById.get(groupId)!
    if (entry.tabIds.length === 0 && !reservedEmpty.has(groupId)) {
      continue
    }
    const survivingSet = new Set(entry.tabIds)
    const recentTabIds = (entry.original.recentTabIds ?? []).filter((id) => survivingSet.has(id))
    const activeTabId = pickSurvivingActiveTab(
      entry.original.tabIds,
      entry.tabIds,
      entry.original.activeTabId,
      recentTabIds
    )
    const nextRecent =
      activeTabId && !recentTabIds.includes(activeTabId)
        ? [...recentTabIds, activeTabId]
        : recentTabIds
    survivingGroups.push({
      id: groupId,
      tabIds: entry.tabIds,
      activeTabId,
      recentTabIds: nextRecent
    })
  }

  if (survivingGroups.length === 0 && remoteLayout.groups.length > 0) {
    survivingGroups = [{ id: activeTargetId, tabIds: [], activeTabId: null, recentTabIds: [] }]
  }

  const survivingIds = new Set(survivingGroups.map((group) => group.id))
  const groupLayout = repairTreeForGroups(sanitizedLocalTree, survivingGroups)
  const successor =
    preferredActive && !survivingIds.has(preferredActive) && sanitizedLocalTree
      ? findClosedGroupSuccessorId(sanitizedLocalTree, preferredActive)
      : null
  const activeGroupId =
    preferredActive && survivingIds.has(preferredActive)
      ? preferredActive
      : successor && survivingIds.has(successor)
        ? successor
        : (survivingGroups[0]?.id ?? null)

  return {
    groups: survivingGroups,
    ...(groupLayout ? { groupLayout } : {}),
    activeGroupId
  }
}

/** Project a server-published layout onto this computer's local split layout while keeping shared tabs canonical. */
export function reconcilePublishedLayoutWithLocalSplitLayout(
  remoteLayout: PublishedWorkspaceLayout,
  localLayout: PairedLocalSplitLayout | null | undefined,
  options?: ReconcileRemoteTabsOptions
): { layout: PublishedWorkspaceLayout; reconciled: ReconciledLocalSplitLayout } {
  const reconciled = reconcileRemoteTabsIntoLocalSplitLayout(
    localLayout,
    {
      groups: remoteLayout.groups,
      groupLayout: remoteLayout.groupLayout,
      tabIds: remoteLayout.tabs.map((tab) => tab.id)
    },
    options
  )
  const tabById = new Map(remoteLayout.tabs.map((tab) => [tab.id, tab]))
  const orderedTabs = reconciled.groups.flatMap((group) =>
    group.tabIds.flatMap((id) => {
      const tab = tabById.get(id)
      return tab ? [tab] : []
    })
  )
  const { groupLayout: _remoteTree, ...rest } = remoteLayout
  const layout: PublishedWorkspaceLayout = {
    ...rest,
    groups: reconciled.groups.map((group) => ({ id: group.id, tabIds: [...group.tabIds] })),
    ...(reconciled.groupLayout ? { groupLayout: reconciled.groupLayout } : {}),
    tabs: orderedTabs
  }
  return { layout, reconciled }
}

/** Fill missing desktop view selection entries for `worktreeId` from a reconciled local split layout. */
export function mergeLocalSplitViewSelection(
  view: DesktopLayoutView,
  worktreeId: string,
  reconciled: ReconciledLocalSplitLayout
): DesktopLayoutView {
  const survivingGroupIds = new Set(reconciled.groups.map((group) => group.id))
  const currentActive = view.activeGroupIdByWorktree?.[worktreeId]
  const needsActive =
    reconciled.activeGroupId !== null && (!currentActive || !survivingGroupIds.has(currentActive))
  const existingGroups = view.groups[worktreeId] ?? {}
  let nextWorkspaceGroups: Record<
    string,
    { activeTabId: string | null; recentTabIds?: string[] }
  > | null = null

  for (const group of reconciled.groups) {
    const existing = existingGroups[group.id]
    const tabSet = new Set(group.tabIds)
    const hasValidExisting =
      existing !== undefined &&
      (existing.activeTabId === null ? group.tabIds.length === 0 : tabSet.has(existing.activeTabId))
    if (!hasValidExisting && group.activeTabId !== undefined) {
      nextWorkspaceGroups ??= { ...existingGroups }
      nextWorkspaceGroups[group.id] = {
        activeTabId: group.activeTabId,
        ...(group.recentTabIds?.length ? { recentTabIds: [...group.recentTabIds] } : {})
      }
    }
  }

  if (!needsActive && !nextWorkspaceGroups) {
    return view
  }
  return {
    ...view,
    ...(needsActive && reconciled.activeGroupId
      ? {
          activeGroupIdByWorktree: {
            ...view.activeGroupIdByWorktree,
            [worktreeId]: reconciled.activeGroupId
          }
        }
      : {}),
    ...(nextWorkspaceGroups
      ? {
          groups: {
            ...view.groups,
            [worktreeId]: nextWorkspaceGroups
          }
        }
      : {})
  }
}

/**
 * Relocate an already-placed tab in a local split layout into `targetGroupId` (optionally at
 * `targetIndex`), collapsing an emptied non-sole source group and updating active selections.
 * Pass `{ activate: false }` to preserve the current active group and target group's active tab.
 * Returns null if `targetGroupId` or `tabId` is absent from `localLayout`.
 */
export function relocateTabInLocalSplitLayout(
  localLayout: PairedLocalSplitLayout | null | undefined,
  tabId: string,
  targetGroupId: string,
  targetIndex?: number,
  now = Date.now(),
  options?: { activate?: boolean }
): PairedLocalSplitLayout | null {
  if (!localLayout || !tabId || !targetGroupId) {
    return null
  }
  const activate = options?.activate ?? true
  const hasTarget = localLayout.groups.some((group) => group.id === targetGroupId)
  const sourceIndex = localLayout.groups.findIndex((group) => group.tabIds.includes(tabId))
  if (!hasTarget || sourceIndex === -1) {
    return null
  }
  const nextGroups: PairedLocalSplitGroup[] = []
  for (const group of localLayout.groups) {
    if (group.id === targetGroupId) {
      const alreadyInGroup = group.tabIds.includes(tabId)
      const nextTabIds =
        targetIndex === undefined && alreadyInGroup
          ? [...group.tabIds]
          : (() => {
              const withoutTab = group.tabIds.filter((id) => id !== tabId)
              const insertAt =
                targetIndex === undefined
                  ? withoutTab.length
                  : Math.min(Math.max(targetIndex, 0), withoutTab.length)
              const ordered = [...withoutTab]
              ordered.splice(insertAt, 0, tabId)
              return ordered
            })()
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
      nextGroups.push({
        id: group.id,
        tabIds: nextTabIds,
        activeTabId,
        recentTabIds
      })
      continue
    }
    if (!group.tabIds.includes(tabId)) {
      nextGroups.push(group)
      continue
    }
    const survivingTabIds = group.tabIds.filter((id) => id !== tabId)
    if (survivingTabIds.length === 0) {
      continue
    }
    const survivingSet = new Set(survivingTabIds)
    const recentTabIds = (group.recentTabIds ?? []).filter((id) => survivingSet.has(id))
    const activeTabId = pickSurvivingActiveTab(
      group.tabIds,
      survivingTabIds,
      group.activeTabId,
      recentTabIds
    )
    nextGroups.push({
      id: group.id,
      tabIds: survivingTabIds,
      activeTabId,
      recentTabIds:
        activeTabId && !recentTabIds.includes(activeTabId)
          ? [...recentTabIds, activeTabId]
          : recentTabIds
    })
  }
  const groupLayout = repairTreeForGroups(localLayout.groupLayout, nextGroups)
  const survivingIds = new Set(nextGroups.map((group) => group.id))
  const previousActive = localLayout.activeGroupId
  const successor =
    !activate && previousActive && !survivingIds.has(previousActive) && localLayout.groupLayout
      ? findClosedGroupSuccessorId(localLayout.groupLayout, previousActive)
      : null
  const activeGroupId = activate
    ? targetGroupId
    : previousActive && survivingIds.has(previousActive)
      ? previousActive
      : successor && survivingIds.has(successor)
        ? successor
        : targetGroupId
  return {
    groups: nextGroups,
    ...(groupLayout ? { groupLayout } : {}),
    activeGroupId,
    updatedAt: now
  }
}
