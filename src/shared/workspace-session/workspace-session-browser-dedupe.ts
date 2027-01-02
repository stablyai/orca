import type { BrowserWorkspace } from '../browser/workspaces/browser-workspace-types'
import { pruneTabGroupLayout } from '../workspace-layout/tab-groups/tab-group-moves'
import type { Tab, TabGroup, TabGroupLayoutNode } from '../workspace-layout/tab-groups/tab-types'
import type { PersistedBrowserPage, WorkspaceSessionState } from './workspace-session-state-types'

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

/** Which group shows each tab that stays: the first one that lists it. */
function findOwnerGroupIds(
  groups: readonly TabGroup[],
  droppedTabToWinner: ReadonlyMap<string, string>
): Map<string, string> {
  const ownerGroupIdByTabId = new Map<string, string>()
  for (const group of groups) {
    for (const tabId of group.tabOrder) {
      if (!droppedTabToWinner.has(tabId) && !ownerGroupIdByTabId.has(tabId)) {
        ownerGroupIdByTabId.set(tabId, group.id)
      }
    }
  }
  return ownerGroupIdByTabId
}

/** When the tab on screen is dropped: its winner, and the group the focus moves to if another one shows it. */
function findMovedFocus(
  groups: readonly TabGroup[],
  droppedTabToWinner: ReadonlyMap<string, string>,
  ownerGroupIdByTabId: ReadonlyMap<string, string>,
  activeGroupId: string | undefined
): { tabId: string; groupId: string | null } | null {
  const activeGroup =
    (activeGroupId ? groups.find((group) => group.id === activeGroupId) : null) ?? groups[0]
  const tabId = activeGroup?.activeTabId && droppedTabToWinner.get(activeGroup.activeTabId)
  if (!tabId) {
    return null
  }
  const ownerGroupId = ownerGroupIdByTabId.get(tabId) ?? null
  return { tabId, groupId: ownerGroupId === activeGroup?.id ? null : ownerGroupId }
}

/** The group's tabs with winners in place of dropped tabs, each once, without tabs another group shows. */
function claimGroupTabs(
  group: TabGroup,
  droppedTabToWinner: ReadonlyMap<string, string>,
  ownerGroupIdByTabId: Map<string, string>
): Set<string> {
  const claimed = new Set<string>()
  for (const savedId of group.tabOrder) {
    const tabId = droppedTabToWinner.get(savedId) ?? savedId
    const ownerGroupId = ownerGroupIdByTabId.get(tabId)
    if (ownerGroupId && ownerGroupId !== group.id) {
      continue
    }
    // A winner no group lists stays with the first group that held one of its duplicates.
    if (tabId !== savedId) {
      ownerGroupIdByTabId.set(tabId, group.id)
    }
    claimed.add(tabId)
  }
  return claimed
}

function sameIds(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  return (
    left === right ||
    (left?.length === right?.length && left?.every((id, index) => id === right?.[index]) === true)
  )
}

function dedupeWorktreeTabGroups(
  groups: readonly TabGroup[],
  droppedTabToWinner: ReadonlyMap<string, string>,
  activeGroupId: string | undefined
): { groups: TabGroup[]; changed: boolean; nextActiveGroupId: string | null } {
  const ownerGroupIdByTabId = findOwnerGroupIds(groups, droppedTabToWinner)
  const movedFocus = findMovedFocus(groups, droppedTabToWinner, ownerGroupIdByTabId, activeGroupId)
  const remap = (tabId: string): string => droppedTabToWinner.get(tabId) ?? tabId

  let changed = false
  const updated: TabGroup[] = []
  const emptiedGroupIds = new Set<string>()
  for (const group of groups) {
    const claimed = claimGroupTabs(group, droppedTabToWinner, ownerGroupIdByTabId)
    const tabOrder = [...claimed]
    let recentTabIds = group.recentTabIds
      ? [...new Set(group.recentTabIds.map(remap).filter((id) => claimed.has(id)))]
      : undefined
    const remappedActive = group.activeTabId ? remap(group.activeTabId) : null
    let activeTabId =
      remappedActive && claimed.has(remappedActive)
        ? remappedActive
        : (recentTabIds?.[0] ?? tabOrder[0] ?? null)
    if (movedFocus && movedFocus.groupId === group.id && claimed.has(movedFocus.tabId)) {
      activeTabId = movedFocus.tabId
      // Why: close and live selection treat the MRU tail as newest.
      recentTabIds = [...(recentTabIds ?? []).filter((id) => id !== activeTabId), activeTabId]
    }
    changed ||=
      !sameIds(tabOrder, group.tabOrder) ||
      activeTabId !== group.activeTabId ||
      !sameIds(recentTabIds, group.recentTabIds)
    if (tabOrder.length === 0 && group.tabOrder.length > 0) {
      emptiedGroupIds.add(group.id)
    }
    updated.push({ ...group, tabOrder, activeTabId, ...(recentTabIds ? { recentTabIds } : {}) })
  }

  const nonEmpty = updated.filter((group) => !emptiedGroupIds.has(group.id))
  const surviving = nonEmpty.length > 0 ? nonEmpty : updated
  const survives = (groupId: string): boolean => surviving.some((group) => group.id === groupId)
  if (movedFocus?.groupId && survives(movedFocus.groupId)) {
    return { groups: surviving, changed, nextActiveGroupId: movedFocus.groupId }
  }
  const activeGroupGone = activeGroupId && !survives(activeGroupId)
  return {
    groups: surviving,
    changed,
    nextActiveGroupId: activeGroupGone ? surviving[0]!.id : null
  }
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
          const pruned = pruneTabGroupLayout(currentLayout, survivingIds)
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
