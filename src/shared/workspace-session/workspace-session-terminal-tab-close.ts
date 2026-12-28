import {
  toVisibleTabType,
  type Tab,
  type TabGroup,
  type TabGroupLayoutNode,
  type WorkspaceVisibleTabType
} from '../workspace-layout/tab-groups/tab-types'
import { equalizeWorkspaceSplits } from '../workspace-layout/tab-groups/equalize-workspace-splits'
import type { WorkspaceSessionState } from './workspace-session-state-types'

export type WorkspaceSessionTerminalTabCloseResult = {
  session: WorkspaceSessionState
  ptyIdsToKill: string[]
  closed: boolean
  pinned: boolean
}

/** The tab a group shows after `closingIds` leave it: most recent remaining, else the closed tab's right neighbour, else the last. */
export function pickNextActiveTabAfterClose(
  group: Pick<TabGroup, 'tabOrder' | 'recentTabIds'>,
  closingIds: ReadonlySet<string>,
  remaining: readonly string[],
  remainingIds: ReadonlySet<string>
): string | null {
  for (let index = (group.recentTabIds?.length ?? 0) - 1; index >= 0; index -= 1) {
    const id = group.recentTabIds![index]
    if (remainingIds.has(id)) {
      return id
    }
  }
  const firstIndices = new Map<string, number>()
  group.tabOrder.forEach((id, index) => {
    if (!firstIndices.has(id)) {
      firstIndices.set(id, index)
    }
  })
  const closingIndex = group.tabOrder.findIndex((id) => closingIds.has(id))
  // -1 matches the pre-index `indexOf` miss, so an id outside `group.tabOrder` never wins.
  return (
    remaining.find((id) => (firstIndices.get(id) ?? -1) > closingIndex) ?? remaining.at(-1) ?? null
  )
}

export function pruneGroupLayout(
  node: TabGroupLayoutNode | undefined,
  validGroupIds: ReadonlySet<string>,
  equalize = false
): TabGroupLayoutNode | undefined {
  const retained = retainGroups(node, validGroupIds)
  return equalize && retained ? equalizeWorkspaceSplits(node, retained) : retained
}

function retainGroups(
  node: TabGroupLayoutNode | undefined,
  validGroupIds: ReadonlySet<string>
): TabGroupLayoutNode | undefined {
  if (!node) {
    return undefined
  }
  if (node.type === 'leaf') {
    return validGroupIds.has(node.groupId) ? node : undefined
  }
  const first = retainGroups(node.first, validGroupIds)
  const second = retainGroups(node.second, validGroupIds)
  if (!first) {
    return second
  }
  if (!second) {
    return first
  }
  return node.first === first && node.second === second ? node : { ...node, first, second }
}

function collectTabPtyIds(
  session: WorkspaceSessionState,
  tabId: string,
  rowPtyId?: string | null
): Set<string> {
  const ids = new Set<string>()
  if (rowPtyId) {
    ids.add(rowPtyId)
  }
  for (const ptyId of Object.values(session.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {})) {
    ids.add(ptyId)
  }
  const remoteSessionId = session.remoteSessionIdsByTabId?.[tabId]
  if (remoteSessionId) {
    ids.add(remoteSessionId)
  }
  return ids
}

export function findUnifiedTerminalTabs(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string
): Tab[] {
  return (session.unifiedTabs?.[worktreeId] ?? []).filter(
    (tab) => tab.contentType === 'terminal' && (tab.entityId === tabId || tab.id === tabId)
  )
}

function deriveActiveSurface(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabs: Tab[],
  groups: TabGroup[],
  activeGroupId: string | undefined
): {
  terminalTabId: string | null
  browserTabId: string | null
  fileId: string | null
  type: WorkspaceVisibleTabType
} {
  const activeGroup = groups.find((group) => group.id === activeGroupId) ?? groups[0] ?? null
  const activeUnified = activeGroup?.activeTabId
    ? (tabs.find((tab) => tab.id === activeGroup.activeTabId && tab.groupId === activeGroup.id) ??
      null)
    : null
  const terminalTabs = session.tabsByWorktree[worktreeId] ?? []
  const browsers = session.browserTabsByWorktree?.[worktreeId] ?? []
  const files = session.openFilesByWorktree?.[worktreeId] ?? []
  const priorTerminal = session.activeTabIdByWorktree?.[worktreeId]
  const terminalFallback = terminalTabs.some((tab) => tab.id === priorTerminal)
    ? (priorTerminal ?? null)
    : (terminalTabs[0]?.id ?? null)
  const priorBrowser = session.activeBrowserTabIdByWorktree?.[worktreeId]
  const browserFallback = browsers.some((tab) => tab.id === priorBrowser)
    ? (priorBrowser ?? null)
    : (browsers[0]?.id ?? null)
  const priorFile = session.activeFileIdByWorktree?.[worktreeId]
  const fileFallback = files.some((file) => file.filePath === priorFile)
    ? (priorFile ?? null)
    : (files[0]?.filePath ?? null)

  if (activeUnified?.contentType === 'terminal') {
    return {
      terminalTabId: activeUnified.entityId,
      browserTabId: browserFallback,
      fileId: fileFallback,
      type: 'terminal'
    }
  }
  if (activeUnified?.contentType === 'browser') {
    return {
      terminalTabId: terminalFallback,
      browserTabId: activeUnified.entityId,
      fileId: fileFallback,
      type: 'browser'
    }
  }
  if (activeUnified) {
    // Chat and room tabs are not editor files: keep the remembered file and TAB_CONTENT_TRAITS' type.
    const visibleType = toVisibleTabType(activeUnified.contentType)
    return {
      terminalTabId: terminalFallback,
      browserTabId: browserFallback,
      fileId: visibleType === 'editor' ? activeUnified.entityId : fileFallback,
      type: visibleType
    }
  }
  if (fileFallback) {
    return {
      terminalTabId: terminalFallback,
      browserTabId: browserFallback,
      fileId: fileFallback,
      type: 'editor'
    }
  }
  if (browserFallback) {
    return {
      terminalTabId: terminalFallback,
      browserTabId: browserFallback,
      fileId: null,
      type: 'browser'
    }
  }
  return { terminalTabId: terminalFallback, browserTabId: null, fileId: null, type: 'terminal' }
}

/** Whether this session holds the terminal tab, as a row or a unified tab. */
export function workspaceSessionListsTerminalTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string
): boolean {
  return (
    session.tabsByWorktree[worktreeId]?.some((tab) => tab.id === tabId) === true ||
    findUnifiedTerminalTabs(session, worktreeId, tabId).length > 0
  )
}

export function closeTerminalTabInWorkspaceSession(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string,
  options: { force?: boolean; equalizeGroups?: boolean } = {}
): WorkspaceSessionTerminalTabCloseResult {
  const terminalRow = session.tabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)
  const unifiedTerminalTabs = findUnifiedTerminalTabs(session, worktreeId, tabId)
  if (!terminalRow && unifiedTerminalTabs.length === 0) {
    return { session, ptyIdsToKill: [], closed: false, pinned: false }
  }
  if (
    options.force !== true &&
    (terminalRow?.isPinned || unifiedTerminalTabs.some((tab) => tab.isPinned))
  ) {
    return { session, ptyIdsToKill: [], closed: false, pinned: true }
  }

  const closingPtyIds = collectTabPtyIds(session, tabId, terminalRow?.ptyId)
  const otherPtyIds = new Set<string>()
  for (const tabs of Object.values(session.tabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.id !== tabId) {
        for (const ptyId of collectTabPtyIds(session, tab.id, tab.ptyId)) {
          otherPtyIds.add(ptyId)
        }
      }
    }
  }
  const ptyIdsToKill = [...closingPtyIds].filter((ptyId) => !otherPtyIds.has(ptyId))
  const closedVisibleIds = new Set(unifiedTerminalTabs.map((tab) => tab.id))
  closedVisibleIds.add(tabId)
  const nextTabs = (session.unifiedTabs?.[worktreeId] ?? []).filter(
    (tab) => !closedVisibleIds.has(tab.id)
  )
  const nextGroups = (session.tabGroups?.[worktreeId] ?? [])
    .map((group) => {
      const tabOrder = group.tabOrder.filter((id) => !closedVisibleIds.has(id))
      const remainingIds = new Set(tabOrder)
      const activeTabId = closedVisibleIds.has(group.activeTabId ?? '')
        ? pickNextActiveTabAfterClose(group, closedVisibleIds, tabOrder, remainingIds)
        : group.activeTabId && remainingIds.has(group.activeTabId)
          ? group.activeTabId
          : (tabOrder[0] ?? null)
      return {
        ...group,
        tabOrder,
        activeTabId,
        recentTabIds: group.recentTabIds?.filter((id) => remainingIds.has(id))
      }
    })
    .filter((group) => group.tabOrder.length > 0)
  const validGroupIds = new Set(nextGroups.map((group) => group.id))
  const priorActiveGroupId = session.activeGroupIdByWorktree?.[worktreeId]
  const nextActiveGroupId = validGroupIds.has(priorActiveGroupId ?? '')
    ? priorActiveGroupId
    : nextGroups[0]?.id
  const nextLayout = pruneGroupLayout(
    session.tabGroupLayouts?.[worktreeId],
    validGroupIds,
    options.equalizeGroups
  )

  const next: WorkspaceSessionState = {
    ...session,
    tabsByWorktree: {
      ...session.tabsByWorktree,
      [worktreeId]: (session.tabsByWorktree[worktreeId] ?? []).filter((tab) => tab.id !== tabId)
    },
    terminalLayoutsByTabId: { ...session.terminalLayoutsByTabId },
    ...(session.localOnlyScrollbackByTabId
      ? { localOnlyScrollbackByTabId: { ...session.localOnlyScrollbackByTabId } }
      : {}),
    unifiedTabs: { ...session.unifiedTabs, [worktreeId]: nextTabs },
    tabGroups: { ...session.tabGroups, [worktreeId]: nextGroups },
    tabGroupLayouts: { ...session.tabGroupLayouts },
    activeGroupIdByWorktree: { ...session.activeGroupIdByWorktree },
    remoteSessionIdsByTabId: { ...session.remoteSessionIdsByTabId },
    sleepingAgentSessionsByPaneKey: { ...session.sleepingAgentSessionsByPaneKey }
  }
  delete next.terminalLayoutsByTabId[tabId]
  delete next.localOnlyScrollbackByTabId?.[tabId]
  delete next.remoteSessionIdsByTabId![tabId]
  if (nextLayout) {
    next.tabGroupLayouts![worktreeId] = nextLayout
  } else {
    delete next.tabGroupLayouts![worktreeId]
  }
  if (nextActiveGroupId) {
    next.activeGroupIdByWorktree![worktreeId] = nextActiveGroupId
  } else {
    delete next.activeGroupIdByWorktree![worktreeId]
  }
  for (const [paneKey, record] of Object.entries(next.sleepingAgentSessionsByPaneKey ?? {})) {
    if (paneKey.startsWith(`${tabId}:`) || record.tabId === tabId) {
      delete next.sleepingAgentSessionsByPaneKey![paneKey]
    }
  }
  const surface = deriveActiveSurface(next, worktreeId, nextTabs, nextGroups, nextActiveGroupId)
  next.activeTabIdByWorktree = {
    ...session.activeTabIdByWorktree,
    [worktreeId]: surface.terminalTabId
  }
  next.activeBrowserTabIdByWorktree = {
    ...session.activeBrowserTabIdByWorktree,
    [worktreeId]: surface.browserTabId
  }
  next.activeFileIdByWorktree = {
    ...session.activeFileIdByWorktree,
    [worktreeId]: surface.fileId
  }
  next.activeTabTypeByWorktree = {
    ...session.activeTabTypeByWorktree,
    [worktreeId]: surface.type
  }
  if (session.activeWorktreeId === worktreeId) {
    next.activeTabId = surface.terminalTabId
    const hasSurface =
      nextTabs.length > 0 ||
      (next.tabsByWorktree[worktreeId]?.length ?? 0) > 0 ||
      (next.browserTabsByWorktree?.[worktreeId]?.length ?? 0) > 0 ||
      (next.openFilesByWorktree?.[worktreeId]?.length ?? 0) > 0
    if (!hasSurface) {
      next.activeWorktreeId = null
      next.activeWorkspaceKey = null
      next.activeWorkspaceExecutionHostId = null
    }
  }
  if ((next.tabsByWorktree[worktreeId]?.length ?? 0) === 0) {
    next.activeWorktreeIdsOnShutdown = next.activeWorktreeIdsOnShutdown?.filter(
      (id) => id !== worktreeId
    )
  }
  return { session: next, ptyIdsToKill, closed: true, pinned: false }
}
