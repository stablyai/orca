// Serialize only the layout fields affected by a WindowViewRecord for a known set of workspaces.

import type { BrowserWorkspace } from '../../browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../tab-groups/tab-types'
import type { TerminalTab } from '../terminal-tab-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import { BLANK_BROWSER_TAB_STATE } from './workspace-layout-beside'
import { editorFileKey, editorTabNamesFile } from '../editor-tabs/workspace-layout-editor-tab-file'
import type { LoadedWorkspaceLayout } from './workspace-layout-load-types'
import { tabsInOrder } from '../workspace-layout-model'
import { saveTabBarEntry, saveTerminalLayout, saveTerminalRow } from './workspace-layout-save-tabs'

export type ViewSaveField =
  | 'tabsByWorktree'
  | 'terminalLayoutsByTabId'
  | 'unifiedTabs'
  | 'tabGroups'
  | 'openFilesByWorktree'
  | 'browserTabsByWorktree'

export function saveWorkspaceFieldsForViewRecord(
  keys: readonly string[],
  loaded: {
    layout: Pick<LoadedWorkspaceLayout['layout'], 'hostId' | 'workspaces'>
    desktopView: LoadedWorkspaceLayout['desktopView']
    facts: Pick<
      LoadedWorkspaceLayout['facts'],
      'tabLabels' | 'terminalRows' | 'scrollback' | 'browserTabs'
    >
  },
  fields: ReadonlySet<ViewSaveField>,
  hasTerminalRowOwner: (key: string) => boolean,
  keysByField?: ReadonlyMap<ViewSaveField, ReadonlySet<string>>
): Partial<WorkspaceSessionState> {
  const { layout, desktopView: view, facts } = loaded
  const out: Partial<WorkspaceSessionState> = {}
  const saveTabs =
    fields.has('tabsByWorktree') &&
    (!keysByField || (keysByField.get('tabsByWorktree')?.size ?? 0) > 0)
  const saveLayouts =
    fields.has('terminalLayoutsByTabId') &&
    (!keysByField || (keysByField.get('terminalLayoutsByTabId')?.size ?? 0) > 0)
  const saveUnified =
    fields.has('unifiedTabs') && (!keysByField || (keysByField.get('unifiedTabs')?.size ?? 0) > 0)
  const saveGroups =
    fields.has('tabGroups') && (!keysByField || (keysByField.get('tabGroups')?.size ?? 0) > 0)
  const saveFiles =
    fields.has('openFilesByWorktree') &&
    (!keysByField || (keysByField.get('openFilesByWorktree')?.size ?? 0) > 0)
  const saveBrowsers =
    fields.has('browserTabsByWorktree') &&
    (!keysByField || (keysByField.get('browserTabsByWorktree')?.size ?? 0) > 0)
  const tabsByWorktree: Record<string, TerminalTab[]> = {}
  const terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] = {}
  const unifiedTabs: Record<string, Tab[]> = {}
  const tabGroups: Record<string, TabGroup[]> = {}
  const openFilesByWorktree: Record<string, PersistedOpenFile[]> = {}
  const browserTabsByWorktree: Record<string, BrowserWorkspace[]> = {}

  for (const key of keys) {
    const workspace = layout.workspaces[key]
    if (!workspace) {
      continue
    }
    const wantTabs = saveTabs && (!keysByField || keysByField.get('tabsByWorktree')!.has(key))
    const wantLayouts =
      saveLayouts && (!keysByField || keysByField.get('terminalLayoutsByTabId')!.has(key))
    const wantUnified = saveUnified && (!keysByField || keysByField.get('unifiedTabs')!.has(key))
    const wantGroups = saveGroups && (!keysByField || keysByField.get('tabGroups')!.has(key))
    const wantFiles =
      saveFiles && (!keysByField || keysByField.get('openFilesByWorktree')!.has(key))
    const wantBrowsers =
      saveBrowsers && (!keysByField || keysByField.get('browserTabsByWorktree')!.has(key))
    const { worktreeId } = workspace
    const scope = {
      workspaceKey: key,
      worktreeId,
      hostId: layout.hostId,
      workspace,
      leaves: workspace.leaves ?? {},
      facts,
      view
    }
    if (wantTabs || wantLayouts || wantUnified) {
      const ordered = tabsInOrder(workspace)
      const tabs = [...ordered, ...workspace.tabs.filter((tab) => !ordered.includes(tab))]
      if (wantTabs) {
        const rows = tabs
          .flatMap((tab) => (tab.kind === 'terminal' ? [tab] : []))
          .map((tab, index) => saveTerminalRow(tab, index, scope))
        if (rows.length > 0 || hasTerminalRowOwner(key)) {
          tabsByWorktree[key] = rows
        }
      }
      if (wantLayouts) {
        for (const tab of tabs) {
          if (tab.kind === 'terminal') {
            terminalLayoutsByTabId[tab.entityId] = saveTerminalLayout(tab, scope)
          }
        }
      }
      if (wantUnified) {
        const persistedGroups = workspace.groups.filter((group) => group.tabOrder.length > 0)
        if (persistedGroups.length > 0) {
          const placement = new Map<string, { groupId: string; index: number }>()
          for (const group of workspace.groups) {
            group.tabOrder.forEach((tabId, index) =>
              placement.set(tabId, { groupId: group.id, index })
            )
          }
          const entries: Tab[] = []
          for (const tab of tabs) {
            const place = placement.get(tab.id)
            if (place) {
              entries.push(
                saveTabBarEntry(tab, { groupId: place.groupId, sortOrder: place.index }, scope)
              )
            }
          }
          unifiedTabs[key] = entries
        }
      }
    }
    if (wantGroups) {
      const groups: TabGroup[] = workspace.groups
        .filter((group) => group.tabOrder.length > 0)
        .map((group) => {
          const selection = view.groups[key]?.[group.id]
          const activeTabId = selection?.activeTabId
          return {
            id: group.id,
            worktreeId,
            activeTabId: activeTabId && group.tabOrder.includes(activeTabId) ? activeTabId : null,
            tabOrder: group.tabOrder,
            ...(selection?.recentTabIds
              ? {
                  recentTabIds: selection.recentTabIds.filter((tabId) =>
                    group.tabOrder.includes(tabId)
                  )
                }
              : {})
          }
        })
      if (groups.length > 0) {
        tabGroups[key] = groups
      }
    }
    if (wantFiles && workspace.editorFiles) {
      const previewTabs = workspace.tabs.filter((tab) => tab.kind === 'editor' && tab.isPreview)
      openFilesByWorktree[key] = workspace.editorFiles.map((file): PersistedOpenFile => ({
        ...file,
        worktreeId,
        ...(previewTabs.some((tab) => editorTabNamesFile(workspace, tab.entityId, file))
          ? { isPreview: true }
          : {}),
        ...view.editorDrafts[key]?.[editorFileKey(file)]
      }))
    }
    if (wantBrowsers && workspace.browserTabs) {
      browserTabsByWorktree[key] = workspace.browserTabs.map((tab): BrowserWorkspace => ({
        ...tab,
        worktreeId,
        ...(facts.browserTabs[key]?.[tab.id] ?? BLANK_BROWSER_TAB_STATE)
      }))
    }
  }
  if (saveTabs) {
    out.tabsByWorktree = tabsByWorktree
  }
  if (saveLayouts) {
    out.terminalLayoutsByTabId = terminalLayoutsByTabId
  }
  if (saveUnified) {
    out.unifiedTabs = unifiedTabs
  }
  if (saveGroups) {
    out.tabGroups = tabGroups
  }
  if (saveFiles) {
    out.openFilesByWorktree = openFilesByWorktree
  }
  if (saveBrowsers) {
    out.browserTabsByWorktree = browserTabsByWorktree
  }
  return out
}
