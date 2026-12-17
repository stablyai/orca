// Serialize only the layout fields affected by a WindowViewRecord for a known set of workspaces.

import type { BrowserWorkspace } from '../../browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../tab-groups/tab-types'
import type { TerminalTab } from '../terminal-tab-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import { BLANK_BROWSER_TAB_STATE } from './workspace-layout-beside'
import { editorFileKey, editorTabFile } from '../editor-tabs/workspace-layout-editor-tab-file'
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
  hasTerminalRowOwner: (key: string) => boolean
): Partial<WorkspaceSessionState> {
  const { layout, desktopView: view, facts } = loaded
  const out: Partial<WorkspaceSessionState> = {}
  const saveTabs = fields.has('tabsByWorktree')
  const saveLayouts = fields.has('terminalLayoutsByTabId')
  const saveUnified = fields.has('unifiedTabs')
  const saveGroups = fields.has('tabGroups')
  const saveFiles = fields.has('openFilesByWorktree')
  const saveBrowsers = fields.has('browserTabsByWorktree')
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
    if (saveTabs || saveLayouts || saveUnified) {
      const ordered = tabsInOrder(workspace)
      const tabs = [...ordered, ...workspace.tabs.filter((tab) => !ordered.includes(tab))]
      if (saveTabs) {
        const rows = tabs
          .flatMap((tab) => (tab.kind === 'terminal' ? [tab] : []))
          .map((tab, index) => saveTerminalRow(tab, index, scope))
        if (rows.length > 0 || hasTerminalRowOwner(key)) {
          tabsByWorktree[key] = rows
        }
      }
      if (saveLayouts) {
        for (const tab of tabs) {
          if (tab.kind === 'terminal') {
            terminalLayoutsByTabId[tab.entityId] = saveTerminalLayout(tab, scope)
          }
        }
      }
      if (saveUnified) {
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
    if (saveGroups) {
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
            ...(group.folders?.length ? { folders: group.folders } : {}),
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
    if (saveFiles && workspace.editorFiles) {
      const previewFiles = new Set(
        workspace.tabs.flatMap((tab) => {
          if (tab.kind !== 'editor' || !tab.isPreview) {
            return []
          }
          const file = editorTabFile(workspace, tab.entityId)
          return file ? [file] : []
        })
      )
      openFilesByWorktree[key] = workspace.editorFiles.map((file): PersistedOpenFile => ({
        ...file,
        worktreeId,
        ...(previewFiles.has(file) ? { isPreview: true } : {}),
        ...view.editorDrafts[key]?.[editorFileKey(file)]
      }))
    }
    if (saveBrowsers && workspace.browserTabs) {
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
