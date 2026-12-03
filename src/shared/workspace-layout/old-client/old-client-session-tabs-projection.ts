// COMPAT(layout-owner): session.tabs rows for phones and older desktops; remove once no supported client (phone or older desktop) speaks session.tabs.
// Preserve session.tabs row/ID/group shapes for older phones/desktops. Runtime adds live handles/status/theme/drafts/certificate errors/document versions and publication fences.

import { browserRow } from './old-client-session-browser-row'
import { defaultAgentChatLabel } from '../../agent-session/conversation-naming/agent-session-chat-label'
import { resolveTerminalTabTitle } from '../tab-groups/tab-title-resolution'
import type {
  RuntimeMobileSessionAgentTab,
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '../../remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot
} from '../../remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalLayoutSnapshot } from '../terminal-tab-types'
import type { ReportedWorkspaceView } from '../workspace-layout-reported-view'
import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import { diffTabRow, editorTabRow } from './old-client-session-editor-rows'
import { agentSessionRowId, publishedTabOrderId, terminalRowId } from './old-client-session-row-ids'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import { groupsInLayoutOrder } from './old-client-group-order'
import { resolveGroupTab } from '../client-views/workspace-layout-views'
import type { DesktopLayoutView, LayoutContentFacts } from '../persistence/workspace-layout-beside'
import type {
  LayoutContentTab,
  LayoutTab,
  LayoutTerminalTab,
  WorkspaceLayout
} from '../workspace-layout-model'

/** Selections belong to the view: current desktop record or a phone’s own record when supported. */
export type SessionTabsView = Pick<
  DesktopLayoutView,
  'activeGroupIdByWorktree' | 'groups' | 'panes' | 'editorDrafts'
>

export type SessionTabsFacts = Pick<
  LayoutContentFacts,
  'tabLabels' | 'terminalRows' | 'browserTabs'
>

/** The snapshot minus what only the runtime stamps: publication epoch, version and fences. */
export type ProjectedSessionTabs = Omit<
  RuntimeMobileSessionTabsSnapshot,
  'publicationEpoch' | 'snapshotVersion' | 'worktreeInstanceId' | 'retiredTerminalSurfaces'
>

type Scope = {
  key: string
  workspace: WorkspaceLayout
  view: SessionTabsView
  facts: SessionTabsFacts
  /** The tab shown in the view's active group; its rows are the active ones. */
  activeTabId: string | null
  /** The user's generated-titles setting, which today's title order reads. */
  generatedTitlesEnabled: boolean
  reportedEditorFiles?: ReportedWorkspaceView['editorFiles']
}

export function projectSessionTabs(
  key: string,
  workspace: WorkspaceLayout,
  view: SessionTabsView,
  facts: SessionTabsFacts,
  generatedTitlesEnabled: boolean,
  /** A client's live view, laid over the saved one (workspace-layout-reported-view.ts). */
  reported?: ReportedWorkspaceView,
  /** The rows last published under this view: a group it never picked a tab in keeps the one shown. */
  shown?: Pick<ProjectedSessionTabs, 'tabGroups'>
): ProjectedSessionTabs {
  if (reported) {
    view = withReportedView(view, key, workspace, reported)
  }
  const activeGroupId = resolveActiveGroupId(workspace, view.activeGroupIdByWorktree?.[key])
  const byId = new Map(workspace.tabs.map((tab) => [tab.id, tab]))
  const groupViews = Object.fromEntries(
    workspace.groups.map((group) => [
      group.id,
      groupSelection(group, view.groups[key]?.[group.id], byId, shown)
    ])
  )
  const scope: Scope = {
    key,
    workspace,
    view,
    facts,
    generatedTitlesEnabled,
    ...(reported?.editorFiles ? { reportedEditorFiles: reported.editorFiles } : {}),
    activeTabId: activeGroupId ? (groupViews[activeGroupId]?.activeTabId ?? null) : null
  }
  const tabs: RuntimeMobileSessionSnapshotTab[] = []
  const tabGroups: RuntimeMobileSessionTabGroup[] = []
  for (const group of groupsInLayoutOrder(workspace)) {
    const tabOrder: string[] = []
    for (const tabId of group.tabOrder) {
      const tab = byId.get(tabId)
      const rows = tab ? projectTab(tab, scope) : []
      if (tab && rows.length > 0) {
        tabs.push(...rows)
        tabOrder.push(publishedTabOrderId(tab))
      }
    }
    if (tabOrder.length === 0) {
      continue
    }
    const shown = new Set(tabOrder)
    const groupView = groupViews[group.id]
    const activeTab = groupView?.activeTabId ? byId.get(groupView.activeTabId) : undefined
    const activeId = activeTab ? publishedTabOrderId(activeTab) : null
    tabGroups.push({
      id: group.id,
      activeTabId: activeId && shown.has(activeId) ? activeId : null,
      tabOrder,
      recentTabIds: (groupView?.recentTabIds ?? []).flatMap((id) => {
        const recent = byId.get(id)
        const published = recent ? publishedTabOrderId(recent) : null
        return published && shown.has(published) ? [published] : []
      })
    })
  }
  const active = tabs.find((tab) => tab.isActive) ?? null
  const tabGroupLayout =
    tabGroups.length > 0
      ? pruneGroupLayout(workspace.groupLayout, new Set(tabGroups.map((group) => group.id)))
      : undefined
  return {
    worktree: key,
    activeGroupId,
    activeTabId: active?.id ?? null,
    activeTabType: active?.type ?? null,
    ...(tabGroups.length > 0 ? { tabGroups } : {}),
    ...(tabGroupLayout ? { tabGroupLayout } : {}),
    tabs
  }
}

/** The view's pick, else its most recent surviving tab, else the tab last shown, else the first
 *  (the read fallback a window restores with). A windowless host has no view writer, so without
 *  the shown tab its pick would move when a pin or move reorders the group. */
function groupSelection(
  group: WorkspaceLayout['groups'][number],
  recorded: { activeTabId: string | null; recentTabIds?: string[] } | undefined,
  byId: ReadonlyMap<string, LayoutTab>,
  shown: Pick<ProjectedSessionTabs, 'tabGroups'> | undefined
): { activeTabId: string | null; recentTabIds: string[] } {
  const resolved = resolveGroupTab(group.tabOrder, recorded)
  const picked = recorded?.activeTabId && group.tabOrder.includes(recorded.activeTabId)
  if (picked || resolved.recentTabIds.length > 0) {
    return resolved
  }
  const shownId = shown?.tabGroups?.find((entry) => entry.id === group.id)?.activeTabId
  const kept = shownId
    ? group.tabOrder.find((id) => {
        const tab = byId.get(id)
        return tab !== undefined && publishedTabOrderId(tab) === shownId
      })
    : undefined
  return kept ? { ...resolved, activeTabId: kept } : resolved
}

/** The workspace's saved view with each fact the report names in its place. Holds only this workspace's
 *  entries, which is all a projection reads, so a large partition's maps are not copied per workspace. */
function withReportedView(
  view: SessionTabsView,
  key: string,
  workspace: WorkspaceLayout,
  reported: ReportedWorkspaceView
): SessionTabsView {
  const groups = { ...view.groups[key] }
  for (const [groupId, activeTabId] of Object.entries(reported.activeTabByGroup ?? {})) {
    groups[groupId] = { ...groups[groupId], activeTabId }
  }
  for (const [groupId, recentTabIds] of Object.entries(reported.recentTabsByGroup ?? {})) {
    groups[groupId] = { activeTabId: groups[groupId]?.activeTabId ?? null, recentTabIds }
  }
  const panes: SessionTabsView['panes'] = {}
  for (const tab of workspace.tabs) {
    const pane = view.panes[tab.entityId]
    if (pane) {
      panes[tab.entityId] = pane
    }
  }
  for (const [tabId, activeLeafId] of Object.entries(reported.focusedLeafByTab ?? {})) {
    panes[tabId] = { expandedLeafId: panes[tabId]?.expandedLeafId ?? null, activeLeafId }
  }
  for (const [tabId, expandedLeafId] of Object.entries(reported.expandedLeafByTab ?? {})) {
    panes[tabId] = { activeLeafId: panes[tabId]?.activeLeafId ?? null, expandedLeafId }
  }
  const activeGroupIdByWorktree = reported.activeGroupId ? { [key]: reported.activeGroupId } : {}
  return { ...view, activeGroupIdByWorktree, groups: { [key]: groups }, panes }
}

/** As a window restores it: the saved group while the workspace has it, else the first group. */
function resolveActiveGroupId(
  workspace: WorkspaceLayout,
  saved: string | undefined
): string | null {
  // An empty group is main's alone: older clients never see one.
  const shown = (id: string) =>
    workspace.groups.some((group) => group.id === id && group.tabOrder.length > 0)
  if (saved && shown(saved)) {
    return saved
  }
  return groupsInLayoutOrder(workspace).find((group) => shown(group.id))?.id ?? null
}

function projectTab(tab: LayoutTab, scope: Scope): RuntimeMobileSessionSnapshotTab[] {
  switch (tab.kind) {
    case 'terminal':
      return terminalRows(tab, scope)
    case 'editor': {
      const row = editorTabRow(tab, scope)
      return row ? [row] : []
    }
    case 'diff': {
      const row = diffTabRow(tab, scope)
      return row ? [row] : []
    }
    case 'browser': {
      const row = browserRow(tab, scope)
      return row ? [row] : []
    }
    case 'agent-session': {
      const row = agentSessionRow(tab, scope)
      return row ? [row] : []
    }
    case 'conflict-review':
    case 'git-graph':
    case 'check-details':
      // Virtual views have no file to read and no compatible session.tabs kind.
      return []
    // A simulator needs the desktop to draw it; the window lists none either.
    case 'simulator':
      return []
    // Old clients have no room view; a room reopens from its sidebar row.
    case 'room':
      return []
  }
}

const tabProps = (tab: LayoutTab) => ({
  ...(tab.color != null ? { color: tab.color } : {}),
  ...(tab.isPinned ? { isPinned: true } : {})
})

function terminalRows(tab: LayoutTerminalTab, scope: Scope): RuntimeMobileSessionTerminalTab[] {
  const leafIds = collectLayoutLeafIdsInOrder(tab.panes.root)
  const leaves = scope.workspace.leaves ?? {}
  const paneView = scope.view.panes[tab.entityId]
  const activeLeafId = paneView?.activeLeafId ?? leafIds[0] ?? null
  const ptyIdsByLeafId = recordOf(leafIds, (leafId) => leaves[leafId]?.ptyId)
  const titlesByLeafId = recordOf(leafIds, (leafId) => leaves[leafId]?.title)
  const parentLayout: TerminalLayoutSnapshot = {
    root: tab.panes.root,
    activeLeafId,
    expandedLeafId: paneView?.expandedLeafId ?? null,
    ...(tab.panes.chatLeafId ? { chatLeafId: tab.panes.chatLeafId } : {}),
    ...(ptyIdsByLeafId ? { ptyIdsByLeafId } : {}),
    ...(titlesByLeafId ? { titlesByLeafId } : {})
  }
  // Tab-wide title/launch evidence applies only to the focused sole pane, matching window publication.
  const root = tab.panes.root
  const tabWide = root?.type === 'leaf' && activeLeafId === root.leafId
  const liveTitle =
    scope.facts.terminalRows[tab.entityId]?.title ?? tab.terminal.defaultTitle ?? 'Terminal'
  return leafIds.map((leafId) => {
    const leaf = leaves[leafId]
    const paneTitle = leaf?.title?.trim() || undefined
    // Custom tab title wins over the sole pane title (#19582); split panes keep their own titles.
    const title = tabWide
      ? resolveTerminalTabTitle(
          { ...tab, title: paneTitle ?? liveTitle },
          scope.generatedTitlesEnabled,
          paneTitle ?? liveTitle
        )
      : (paneTitle ?? 'Terminal')
    return {
      type: 'terminal',
      id: terminalRowId(tab.entityId, leafId),
      title,
      // Send cleared names as null; paired desktops read absence as keep mine.
      customTitle: tab.customTitle?.trim() || null,
      ...(tabWide && tab.quickCommandLabel?.trim()
        ? { quickCommandLabel: tab.quickCommandLabel.trim() }
        : {}),
      ...(tabWide && tab.aiVaultTitle?.title.trim() ? { aiVaultTitle: tab.aiVaultTitle } : {}),
      ...(tabWide && scope.generatedTitlesEnabled && tab.generatedTitle?.trim()
        ? { generatedTitle: tab.generatedTitle.trim() }
        : {}),
      parentTabId: tab.entityId,
      leafId,
      ...(leaf?.ptyId ? { ptyId: leaf.ptyId } : {}),
      ...(leaf?.incarnationId ? { incarnationId: leaf.incarnationId } : {}),
      ...(tabWide && tab.terminal.launchAgent ? { launchAgent: tab.terminal.launchAgent } : {}),
      ...(tab.terminal.startupCwd ? { startupCwd: tab.terminal.startupCwd } : {}),
      parentLayout,
      ...tabProps(tab),
      ...(tab.viewMode ? { viewMode: tab.viewMode } : {}),
      isActive: scope.activeTabId === tab.id && leafId === activeLeafId
    }
  })
}

function recordOf(
  keys: string[],
  read: (key: string) => string | undefined
): Record<string, string> | undefined {
  const entries = keys.flatMap((key) => {
    const value = read(key)
    return value ? [[key, value] as const] : []
  })
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** The row names its agent; a chat tab whose agent is unknown has nothing to open. */
function agentSessionRow(tab: LayoutContentTab, scope: Scope): RuntimeMobileSessionAgentTab | null {
  const agent = tab.agentSessionAgent
  if (!agent) {
    return null
  }
  return {
    type: 'agent-session',
    id: agentSessionRowId(tab.entityId, tab.id),
    title:
      tab.customTitle?.trim() ||
      scope.facts.tabLabels[scope.key]?.[tab.id] ||
      defaultAgentChatLabel(agent),
    sessionId: tab.entityId,
    agent,
    ...tabProps(tab),
    isActive: scope.activeTabId === tab.id
  }
}
