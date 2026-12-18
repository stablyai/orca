// Lay a client's live reported view over the saved workspace view for switch-on session.tabs projection.

import type { DesktopLayoutView } from '../persistence/workspace-layout-beside'
import type { WorkspaceLayout } from '../workspace-layout-model'
import type { ReportedWorkspaceView } from '../workspace-layout-reported-view'

type ReportedViewBase = Pick<
  DesktopLayoutView,
  'activeGroupIdByWorktree' | 'groups' | 'panes' | 'editorDrafts'
>

/** The workspace's saved view with each fact the report names in its place. Holds only this workspace's
 *  entries, which is all a projection reads, so a large partition's maps are not copied per workspace. */
export function withReportedView<T extends ReportedViewBase>(
  view: T,
  key: string,
  workspace: WorkspaceLayout,
  reported: ReportedWorkspaceView
): T {
  const groups = { ...view.groups[key] }
  for (const [groupId, activeTabId] of Object.entries(reported.activeTabByGroup ?? {})) {
    groups[groupId] = { ...groups[groupId], activeTabId }
  }
  for (const [groupId, recentTabIds] of Object.entries(reported.recentTabsByGroup ?? {})) {
    groups[groupId] = { activeTabId: groups[groupId]?.activeTabId ?? null, recentTabIds }
  }
  const panes: ReportedViewBase['panes'] = {}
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
