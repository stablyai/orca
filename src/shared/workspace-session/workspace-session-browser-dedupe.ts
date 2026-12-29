import type { BrowserWorkspace } from '../browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup, TabGroupLayoutNode } from '../workspace-layout/tab-groups/tab-types'
import type { PersistedBrowserPage, WorkspaceSessionState } from './workspace-session-state-types'

function pruneLayoutToGroupIds(
  layout: TabGroupLayoutNode | undefined,
  validGroupIds: ReadonlySet<string>
): TabGroupLayoutNode | null {
  if (!layout) {
    return null
  }
  if (layout.type === 'leaf') {
    return validGroupIds.has(layout.groupId) ? layout : null
  }
  const first = pruneLayoutToGroupIds(layout.first, validGroupIds)
  const second = pruneLayoutToGroupIds(layout.second, validGroupIds)
  return first && second ? { ...layout, first, second } : (first ?? second)
}

function isSubsetOf(subset: ReadonlySet<string>, superset: ReadonlySet<string>): boolean {
  if (subset.size > superset.size) {
    return false
  }
  for (const id of subset) {
    if (!superset.has(id)) {
      return false
    }
  }
  return true
}

/**
 * Finds duplicate workspaces whose saved page records are a subset of a surviving workspace's
 * page records. Rows without page records are left untouched so no record is ever dropped.
 */
function findDroppedDuplicateWorkspaces(
  workspaces: readonly BrowserWorkspace[],
  pagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
): Map<string, string> {
  const droppedToWinner = new Map<string, string>()
  if (!pagesByWorkspace) {
    return droppedToWinner
  }
  const seenPageIds = new Set<string>()
  let hasOverlap = false
  const entries = workspaces.flatMap((ws, index) => {
    const pages = pagesByWorkspace[ws.id]
    if (!pages?.length) {
      return []
    }
    const pageIds = new Set(pages.map((page) => page.id))
    for (const id of pageIds) {
      hasOverlap ||= seenPageIds.has(id)
      seenPageIds.add(id)
    }
    return [
      {
        ws,
        pageIds,
        hostNamed: pageIds.has(ws.id),
        hasRemoteEnv: pages.some((page) => Boolean(page.browserRuntimeEnvironmentId?.trim())),
        index
      }
    ]
  })
  if (!hasOverlap || entries.length < 2) {
    return droppedToWinner
  }
  entries.sort(
    (a, b) =>
      b.pageIds.size - a.pageIds.size ||
      Number(b.hostNamed) - Number(a.hostNamed) ||
      Number(b.hasRemoteEnv) - Number(a.hasRemoteEnv) ||
      a.index - b.index
  )
  const kept: typeof entries = []
  for (const entry of entries) {
    const winner = kept.find((candidate) => isSubsetOf(entry.pageIds, candidate.pageIds))
    if (winner) {
      droppedToWinner.set(entry.ws.id, winner.ws.id)
    } else {
      kept.push(entry)
    }
  }
  return droppedToWinner
}

function dedupeWorktreeUnifiedTabs(
  tabs: readonly Tab[],
  droppedToWinner: ReadonlyMap<string, string>
): { tabs: Tab[]; changed: boolean; droppedTabToWinner: Map<string, string> } {
  const droppedTabToWinner = new Map<string, string>()
  const winnerTabIdByWorkspaceId = new Map<string, string>()
  for (const tab of tabs) {
    if (tab.contentType === 'browser' && !droppedToWinner.has(tab.entityId)) {
      winnerTabIdByWorkspaceId.set(
        tab.entityId,
        winnerTabIdByWorkspaceId.get(tab.entityId) ?? tab.id
      )
    }
  }
  const next: Tab[] = []
  let changed = false
  for (const tab of tabs) {
    if (tab.contentType !== 'browser' || !droppedToWinner.has(tab.entityId)) {
      next.push(tab)
      continue
    }
    changed = true
    const winnerId = droppedToWinner.get(tab.entityId)!
    const winnerTabId = winnerTabIdByWorkspaceId.get(winnerId)
    if (winnerTabId) {
      droppedTabToWinner.set(tab.id, winnerTabId)
    } else {
      winnerTabIdByWorkspaceId.set(winnerId, tab.id)
      next.push({ ...tab, entityId: winnerId })
    }
  }
  return { tabs: next, changed, droppedTabToWinner }
}

function dedupeWorktreeTabGroups(
  groups: readonly TabGroup[],
  droppedTabToWinner: ReadonlyMap<string, string>,
  activeGroupId: string | undefined
): { groups: TabGroup[]; changed: boolean; nextActiveGroupId: string | null } {
  const ownerGroupIdByTabId = new Map<string, string>()
  for (const group of groups) {
    for (const tabId of group.tabOrder) {
      if (!droppedTabToWinner.has(tabId) && !ownerGroupIdByTabId.has(tabId)) {
        ownerGroupIdByTabId.set(tabId, group.id)
      }
    }
  }
  const activeGroup =
    (activeGroupId ? groups.find((group) => group.id === activeGroupId) : null) ?? groups[0]
  const promotedFocusTabId =
    activeGroup?.activeTabId && droppedTabToWinner.has(activeGroup.activeTabId)
      ? droppedTabToWinner.get(activeGroup.activeTabId)!
      : null
  const promotedActiveGroupId =
    promotedFocusTabId && ownerGroupIdByTabId.get(promotedFocusTabId) !== activeGroup?.id
      ? (ownerGroupIdByTabId.get(promotedFocusTabId) ?? null)
      : null

  const remap = (tabId: string): string => droppedTabToWinner.get(tabId) ?? tabId
  let changed = false
  const updated: TabGroup[] = []
  const emptiedGroupIds = new Set<string>()
  for (const group of groups) {
    const nextOrder: string[] = []
    const seen = new Set<string>()
    for (const rawId of group.tabOrder) {
      const mapped = remap(rawId)
      const ownerGroupId = ownerGroupIdByTabId.get(mapped)
      if (ownerGroupId && ownerGroupId !== group.id) {
        changed = true
        continue
      }
      if (mapped !== rawId) {
        changed = true
        ownerGroupIdByTabId.set(mapped, group.id)
      }
      if (!seen.has(mapped)) {
        seen.add(mapped)
        nextOrder.push(mapped)
      } else {
        changed = true
      }
    }
    const baseRecent = group.recentTabIds
      ? [...new Set(group.recentTabIds.map(remap).filter((id) => seen.has(id)))]
      : undefined
    const promoteHere =
      promotedFocusTabId !== null &&
      promotedActiveGroupId === group.id &&
      seen.has(promotedFocusTabId)
    const mappedActive = group.activeTabId ? remap(group.activeTabId) : null
    const nextActive = promoteHere
      ? promotedFocusTabId
      : mappedActive && seen.has(mappedActive)
        ? mappedActive
        : (baseRecent?.[0] ?? nextOrder[0] ?? null)
    const nextRecent = promoteHere
      ? // Why: close and live selection treat the MRU tail as newest.
        [...(baseRecent ?? []).filter((id) => id !== promotedFocusTabId), promotedFocusTabId]
      : baseRecent
    changed ||=
      nextActive !== group.activeTabId ||
      (group.recentTabIds !== undefined &&
        (nextRecent?.length !== group.recentTabIds.length ||
          nextRecent.some((id, idx) => id !== group.recentTabIds?.[idx]))) ||
      (group.recentTabIds === undefined && nextRecent !== undefined)
    if (nextOrder.length === 0 && group.tabOrder.length > 0) {
      emptiedGroupIds.add(group.id)
    }
    updated.push({
      ...group,
      tabOrder: nextOrder,
      activeTabId: nextActive,
      ...(nextRecent !== undefined ? { recentTabIds: nextRecent } : {})
    })
  }
  const nonEmpty = updated.filter((group) => !emptiedGroupIds.has(group.id))
  const surviving = nonEmpty.length > 0 ? nonEmpty : updated
  const survivingIds = new Set(surviving.map((group) => group.id))
  const nextActiveGroupId =
    promotedActiveGroupId && survivingIds.has(promotedActiveGroupId)
      ? promotedActiveGroupId
      : activeGroupId && !survivingIds.has(activeGroupId)
        ? surviving[0]!.id
        : null
  return { groups: surviving, changed, nextActiveGroupId }
}

/**
 * Collapses saved duplicate browser workspaces that share page records within a worktree,
 * remapping unified tabs, groups, active pointers and page records onto the surviving workspace.
 * Idempotent and lossless: returns the original session reference when nothing needed collapsing.
 */
export function dedupeWorkspaceSessionBrowserWorkspaces(
  session: WorkspaceSessionState
): WorkspaceSessionState {
  const tabsByWorktree = session.browserTabsByWorktree
  if (!tabsByWorktree) {
    return session
  }
  let nextTabs: Record<string, BrowserWorkspace[]> | undefined
  let nextPages: Record<string, PersistedBrowserPage[]> | undefined
  let nextActiveBrowser: Record<string, string | null> | undefined
  let nextUnified: Record<string, Tab[]> | undefined
  let nextGroups: Record<string, TabGroup[]> | undefined
  let nextLayouts: Record<string, TabGroupLayoutNode> | undefined
  let nextActiveGroup: Record<string, string> | undefined

  for (const [worktreeId, workspaces] of Object.entries(tabsByWorktree)) {
    if (!Array.isArray(workspaces) || workspaces.length < 2) {
      continue
    }
    const droppedToWinner = findDroppedDuplicateWorkspaces(
      workspaces,
      session.browserPagesByWorkspace
    )
    if (droppedToWinner.size === 0) {
      continue
    }
    nextTabs ??= { ...tabsByWorktree }
    nextTabs[worktreeId] = workspaces.filter((ws) => !droppedToWinner.has(ws.id))
    for (const droppedId of droppedToWinner.keys()) {
      if (
        session.browserPagesByWorkspace &&
        droppedId in (nextPages ?? session.browserPagesByWorkspace)
      ) {
        nextPages ??= { ...session.browserPagesByWorkspace }
        delete nextPages[droppedId]
      }
    }
    const activeBrowserId = session.activeBrowserTabIdByWorktree?.[worktreeId]
    if (activeBrowserId && droppedToWinner.has(activeBrowserId)) {
      nextActiveBrowser ??= { ...session.activeBrowserTabIdByWorktree }
      nextActiveBrowser[worktreeId] = droppedToWinner.get(activeBrowserId)!
    }
    const worktreeUnified = session.unifiedTabs?.[worktreeId]
    const unified = worktreeUnified
      ? dedupeWorktreeUnifiedTabs(worktreeUnified, droppedToWinner)
      : null
    if (unified?.changed) {
      nextUnified ??= { ...session.unifiedTabs }
      nextUnified[worktreeId] = unified.tabs
    }
    const worktreeGroups = session.tabGroups?.[worktreeId]
    if (worktreeGroups && unified && unified.droppedTabToWinner.size > 0) {
      const currentActiveGroup = session.activeGroupIdByWorktree?.[worktreeId]
      const groupsResult = dedupeWorktreeTabGroups(
        worktreeGroups,
        unified.droppedTabToWinner,
        currentActiveGroup
      )
      if (groupsResult.changed) {
        nextGroups ??= { ...session.tabGroups }
        nextGroups[worktreeId] = groupsResult.groups
        if (groupsResult.groups.length < worktreeGroups.length) {
          const survivingIds = new Set(groupsResult.groups.map((g) => g.id))
          const currentLayout = session.tabGroupLayouts?.[worktreeId]
          const pruned = pruneLayoutToGroupIds(currentLayout, survivingIds)
          if (pruned && pruned !== currentLayout) {
            nextLayouts ??= { ...session.tabGroupLayouts }
            nextLayouts[worktreeId] = pruned
          }
        }
        if (
          groupsResult.nextActiveGroupId &&
          groupsResult.nextActiveGroupId !== currentActiveGroup
        ) {
          nextActiveGroup ??= { ...session.activeGroupIdByWorktree }
          nextActiveGroup[worktreeId] = groupsResult.nextActiveGroupId
        }
      }
    }
  }
  return nextTabs
    ? {
        ...session,
        browserTabsByWorktree: nextTabs,
        ...(nextPages ? { browserPagesByWorkspace: nextPages } : {}),
        ...(nextActiveBrowser ? { activeBrowserTabIdByWorktree: nextActiveBrowser } : {}),
        ...(nextUnified ? { unifiedTabs: nextUnified } : {}),
        ...(nextGroups ? { tabGroups: nextGroups } : {}),
        ...(nextLayouts ? { tabGroupLayouts: nextLayouts } : {}),
        ...(nextActiveGroup ? { activeGroupIdByWorktree: nextActiveGroup } : {})
      }
    : session
}
