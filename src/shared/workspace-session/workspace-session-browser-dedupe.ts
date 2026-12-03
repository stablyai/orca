import type { BrowserWorkspace } from '../browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup, TabGroupLayoutNode } from '../workspace-layout/tab-groups/tab-types'
import type { PersistedBrowserPage, WorkspaceSessionState } from './workspace-session-state-types'

function workspacePageSummary(
  workspace: BrowserWorkspace,
  pagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
): { primaryIds: string[]; matchKeys: string[]; hasRemoteEnv: boolean } {
  const pages = pagesByWorkspace?.[workspace.id] ?? []
  if (pages.length > 0) {
    const matchKeys = new Set<string>()
    let hasRemoteEnv = false
    for (const page of pages) {
      matchKeys.add(page.id)
      const remoteId = page.remoteBrowserPageId?.trim()
      if (remoteId) {
        matchKeys.add(remoteId)
      }
      if (page.browserRuntimeEnvironmentId?.trim()) {
        hasRemoteEnv = true
      }
    }
    return { primaryIds: pages.map((p) => p.id), matchKeys: [...matchKeys], hasRemoteEnv }
  }
  const primaryIds = [
    ...new Set(
      [workspace.activePageId, ...(workspace.pageIds ?? [])].filter((id): id is string =>
        Boolean(id)
      )
    )
  ]
  return { primaryIds, matchKeys: primaryIds, hasRemoteEnv: false }
}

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

function findDroppedDuplicateWorkspaces(
  workspaces: readonly BrowserWorkspace[],
  pagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
): Map<string, string> {
  const infoById = new Map(
    workspaces.map((ws) => [ws.id, workspacePageSummary(ws, pagesByWorkspace)])
  )
  const workspacesByPageKey = new Map<string, BrowserWorkspace[]>()
  for (const ws of workspaces) {
    for (const key of infoById.get(ws.id)!.matchKeys) {
      const list = workspacesByPageKey.get(key)
      if (list) {
        list.push(ws)
      } else {
        workspacesByPageKey.set(key, [ws])
      }
    }
  }
  const droppedToWinner = new Map<string, string>()
  for (const [pageKey, group] of workspacesByPageKey) {
    const candidates = group.filter((ws) => !droppedToWinner.has(ws.id))
    if (candidates.length < 2) {
      continue
    }
    // Never drop a workspace with extra pages; otherwise prefer the host-named id, then remote-stamped, then first.
    const winner = [...candidates].sort((a, b) => {
      const infoA = infoById.get(a.id)!
      const infoB = infoById.get(b.id)!
      return (
        infoB.primaryIds.length - infoA.primaryIds.length ||
        Number(b.id === pageKey) - Number(a.id === pageKey) ||
        Number(infoB.hasRemoteEnv) - Number(infoA.hasRemoteEnv)
      )
    })[0]!
    const winnerKeys = new Set(infoById.get(winner.id)!.matchKeys)
    for (const candidate of candidates) {
      if (candidate.id === winner.id) {
        continue
      }
      const keys = infoById.get(candidate.id)!.matchKeys
      if (keys.length > 0 && keys.every((key) => winnerKeys.has(key))) {
        droppedToWinner.set(candidate.id, winner.id)
      }
    }
  }
  return droppedToWinner
}

function resolveWinner(map: ReadonlyMap<string, string>, id: string): string {
  let current = id
  const visited = new Set<string>()
  while (map.has(current) && !visited.has(current)) {
    visited.add(current)
    current = map.get(current)!
  }
  return current
}

function dedupeWorktreeTabGroups(
  groups: readonly TabGroup[],
  droppedTabToWinner: ReadonlyMap<string, string>
): { groups: TabGroup[]; changed: boolean; emptiedGroupIds: Set<string> } {
  const ownerGroupIdByTabId = new Map<string, string>()
  for (const group of groups) {
    for (const tabId of group.tabOrder) {
      if (!droppedTabToWinner.has(tabId) && !ownerGroupIdByTabId.has(tabId)) {
        ownerGroupIdByTabId.set(tabId, group.id)
      }
    }
  }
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
    const nextRecent = group.recentTabIds
      ? [...new Set(group.recentTabIds.map(remap).filter((id) => seen.has(id)))]
      : undefined
    const mappedActive = group.activeTabId ? remap(group.activeTabId) : null
    const nextActive =
      mappedActive && seen.has(mappedActive)
        ? mappedActive
        : (nextRecent?.[0] ?? nextOrder[0] ?? null)
    if (
      nextActive !== group.activeTabId ||
      (group.recentTabIds !== undefined &&
        (nextRecent?.length !== group.recentTabIds.length ||
          nextRecent.some((id, idx) => id !== group.recentTabIds?.[idx])))
    ) {
      changed = true
    }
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
  return { groups: updated, changed, emptiedGroupIds }
}

/**
 * Collapses saved duplicate browser workspaces that share a page id within a worktree,
 * remapping unified tabs, groups, active pointers and page records onto the surviving workspace.
 * Returns the original session reference when nothing needed collapsing.
 */
export function dedupeWorkspaceSessionBrowserWorkspaces(
  session: WorkspaceSessionState
): WorkspaceSessionState {
  const tabsByWorktree = session.browserTabsByWorktree
  if (!tabsByWorktree) {
    return session
  }

  let nextBrowserTabsByWorktree: Record<string, BrowserWorkspace[]> | undefined
  let nextBrowserPagesByWorkspace: Record<string, PersistedBrowserPage[]> | undefined
  let nextActiveBrowserTabIdByWorktree: Record<string, string | null> | undefined
  let nextUnifiedTabs: Record<string, Tab[]> | undefined
  let nextTabGroups: Record<string, TabGroup[]> | undefined
  let nextTabGroupLayouts: Record<string, TabGroupLayoutNode> | undefined
  let nextActiveGroupIdByWorktree: Record<string, string> | undefined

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

    nextBrowserTabsByWorktree ??= { ...tabsByWorktree }
    nextBrowserTabsByWorktree[worktreeId] = workspaces.filter((ws) => !droppedToWinner.has(ws.id))

    if (session.browserPagesByWorkspace) {
      for (const droppedId of droppedToWinner.keys()) {
        const winnerId = resolveWinner(droppedToWinner, droppedId)
        const currentPages = nextBrowserPagesByWorkspace ?? session.browserPagesByWorkspace
        const droppedPages = currentPages[droppedId]
        if (droppedPages && !currentPages[winnerId]?.length) {
          nextBrowserPagesByWorkspace ??= { ...session.browserPagesByWorkspace }
          nextBrowserPagesByWorkspace[winnerId] = droppedPages.map((page) => ({
            ...page,
            workspaceId: winnerId
          }))
        }
        if (droppedId in currentPages) {
          nextBrowserPagesByWorkspace ??= { ...session.browserPagesByWorkspace }
          delete nextBrowserPagesByWorkspace[droppedId]
        }
      }
    }

    const activeBrowserId = session.activeBrowserTabIdByWorktree?.[worktreeId]
    if (activeBrowserId && droppedToWinner.has(activeBrowserId)) {
      nextActiveBrowserTabIdByWorktree ??= { ...session.activeBrowserTabIdByWorktree }
      nextActiveBrowserTabIdByWorktree[worktreeId] = resolveWinner(droppedToWinner, activeBrowserId)
    }

    const droppedUnifiedTabToWinner = new Map<string, string>()
    const worktreeUnifiedTabs = session.unifiedTabs?.[worktreeId]
    if (worktreeUnifiedTabs) {
      const winnerTabIdByWorkspaceId = new Map<string, string>()
      for (const tab of worktreeUnifiedTabs) {
        if (
          tab.contentType === 'browser' &&
          !droppedToWinner.has(tab.entityId) &&
          !winnerTabIdByWorkspaceId.has(tab.entityId)
        ) {
          winnerTabIdByWorkspaceId.set(tab.entityId, tab.id)
        }
      }
      const dedupedTabs: Tab[] = []
      let unifiedChanged = false
      for (const tab of worktreeUnifiedTabs) {
        if (tab.contentType !== 'browser' || !droppedToWinner.has(tab.entityId)) {
          dedupedTabs.push(tab)
          continue
        }
        unifiedChanged = true
        const winnerId = resolveWinner(droppedToWinner, tab.entityId)
        const winnerTabId = winnerTabIdByWorkspaceId.get(winnerId)
        if (winnerTabId) {
          droppedUnifiedTabToWinner.set(tab.id, winnerTabId)
        } else {
          winnerTabIdByWorkspaceId.set(winnerId, tab.id)
          dedupedTabs.push({ ...tab, entityId: winnerId })
        }
      }
      if (unifiedChanged) {
        nextUnifiedTabs ??= { ...session.unifiedTabs }
        nextUnifiedTabs[worktreeId] = dedupedTabs
      }
    }

    const worktreeGroups = session.tabGroups?.[worktreeId]
    if (worktreeGroups && droppedUnifiedTabToWinner.size > 0) {
      const {
        groups: updated,
        changed,
        emptiedGroupIds
      } = dedupeWorktreeTabGroups(worktreeGroups, droppedUnifiedTabToWinner)
      if (changed) {
        const nonEmpty = updated.filter((group) => !emptiedGroupIds.has(group.id))
        const surviving = nonEmpty.length > 0 ? nonEmpty : updated
        nextTabGroups ??= { ...session.tabGroups }
        nextTabGroups[worktreeId] = surviving
        if (surviving.length < updated.length) {
          const survivingIds = new Set(surviving.map((g) => g.id))
          const currentLayout = session.tabGroupLayouts?.[worktreeId]
          const pruned = pruneLayoutToGroupIds(currentLayout, survivingIds)
          if (pruned && pruned !== currentLayout) {
            nextTabGroupLayouts ??= { ...session.tabGroupLayouts }
            nextTabGroupLayouts[worktreeId] = pruned
          }
          const currentActiveGroup = session.activeGroupIdByWorktree?.[worktreeId]
          if (currentActiveGroup && !survivingIds.has(currentActiveGroup)) {
            nextActiveGroupIdByWorktree ??= { ...session.activeGroupIdByWorktree }
            nextActiveGroupIdByWorktree[worktreeId] = surviving[0]!.id
          }
        }
      }
    }
  }

  if (!nextBrowserTabsByWorktree) {
    return session
  }
  return {
    ...session,
    browserTabsByWorktree: nextBrowserTabsByWorktree,
    ...(nextBrowserPagesByWorkspace
      ? { browserPagesByWorkspace: nextBrowserPagesByWorkspace }
      : {}),
    ...(nextActiveBrowserTabIdByWorktree
      ? { activeBrowserTabIdByWorktree: nextActiveBrowserTabIdByWorktree }
      : {}),
    ...(nextUnifiedTabs ? { unifiedTabs: nextUnifiedTabs } : {}),
    ...(nextTabGroups ? { tabGroups: nextTabGroups } : {}),
    ...(nextTabGroupLayouts ? { tabGroupLayouts: nextTabGroupLayouts } : {}),
    ...(nextActiveGroupIdByWorktree ? { activeGroupIdByWorktree: nextActiveGroupIdByWorktree } : {})
  }
}
