import { filterRecord, omitStoredFields, withoutKey } from '../persistence/stored-record-fields'
import { partitionPinnedTabOrder } from '../tab-groups/tab-order'
import { getNextTerminalOrdinal } from '../terminal-topology/terminal-tab-ordinal'
import { layoutContainsLeafId } from '../terminal-topology/terminal-pane-tree'
import { keptAfterEditorClose } from '../editor-tabs/workspace-layout-editor-tab-file'
import {
  applied,
  boundPtyIds,
  boundStoppedPtys,
  workspaceOrEmpty,
  findTab,
  findTerminal,
  leafIdsOf,
  placeNewTab,
  refuse,
  updateTab,
  type Applied
} from './workspace-layout-command-steps'
import type {
  CommandOf,
  LayoutCommandResult,
  LayoutContext,
  LayoutStoppedPty
} from '../workspace-layout-command-types'
import {
  paneKeyOf,
  type LayoutClosedTab,
  type LayoutTab,
  type LayoutTerminalTab,
  type WorkspaceLayout,
  type WorkspaceLayoutModel
} from '../workspace-layout-model'
import { admitsInitialSurface } from './workspace-layout-initial-surface'
import { adoptedLeaf, appliedHeldAdoption } from './workspace-layout-terminal-adoption'
import { removeTabFromWorkspace, withWorkspace } from './workspace-layout-removal'

type RefusedClose = NonNullable<LayoutCommandResult['refused']>[number]

export function createTerminalTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'createTerminalTab'>,
  context: LayoutContext
): Applied {
  if (
    command.initial &&
    !admitsInitialSurface(model, command.workspace, command.initial, context.visibility)
  ) {
    return applied(model)
  }
  const held = command.adopt && appliedHeldAdoption(model, command.workspace, command.adopt)
  if (held) {
    return held
  }
  const workspace = workspaceOrEmpty(model, command.workspace)
  const terminals = workspace.tabs.flatMap((tab) => (tab.kind === 'terminal' ? [tab] : []))
  const ordinal = getNextTerminalOrdinal(
    terminals.map((tab) => ({ defaultTitle: tab.terminal.defaultTitle, title: '' }))
  )
  const id = command.tabId ?? context.mintId()
  const leafId = command.leafId ?? context.mintLeafId()
  const tab: LayoutTerminalTab = {
    id,
    entityId: id,
    createdAt: command.createdAt ?? context.now(),
    customTitle: command.title ?? null,
    color: command.color ?? null,
    ...(command.quickCommandLabel ? { quickCommandLabel: command.quickCommandLabel } : {}),
    ...(command.viewMode ? { viewMode: command.viewMode } : {}),
    kind: 'terminal',
    terminal: { defaultTitle: `Terminal ${ordinal}`, ...command.creation },
    panes: { root: { type: 'leaf', leafId } }
  }
  const placed = placeNewTab(workspace, command.workspace, tab, command, context)
  const paneKey = paneKeyOf(id, leafId)
  if (command.adopt) {
    // Its terminal already runs: the pane binds to it and nothing starts.
    const leaves = { ...placed.leaves, [leafId]: adoptedLeaf(command.adopt) }
    const adopted = withWorkspace(model, command.workspace, { ...placed, leaves })
    return applied(adopted, { tabId: id, leafId, paneKey })
  }
  return applied(
    withWorkspace(model, command.workspace, placed),
    { tabId: id, leafId, paneKey },
    { startPaneKeys: [paneKey] }
  )
}

/** Removes a tab and its content record; a terminal tab's pane data goes with it. */
export function closeTab(
  model: WorkspaceLayoutModel,
  key: string,
  tabId: string
): WorkspaceLayoutModel {
  const workspace = model.workspaces[key]!
  const tab = findTab(workspace, tabId)!
  let next: WorkspaceLayout = removeTabFromWorkspace(workspace, tabId)
  if (tab.kind === 'terminal' && next.leaves) {
    const leafIds = leafIdsOf(tab)
    next = { ...next, leaves: filterRecord(next.leaves, (leafId) => !leafIds.includes(leafId)) }
  }
  if (
    tab.kind === 'editor' &&
    next.editorFiles &&
    !next.tabs.some((entry) => entry.entityId === tab.entityId)
  ) {
    next = {
      ...next,
      editorFiles: next.editorFiles.filter(
        // Keep dropped tabs in the closed-tab list.
        keptAfterEditorClose(workspace, next, tab.entityId)
      )
    }
  }
  if (next.editorViews) {
    next = { ...next, editorViews: withoutKey(next.editorViews, tabId) }
  }
  if (tab.kind === 'browser' && next.browserTabs) {
    next = { ...next, browserTabs: next.browserTabs.filter((entry) => entry.id !== tab.entityId) }
  }
  return withWorkspace(model, key, next)
}

export function closeTabs(
  model: WorkspaceLayoutModel,
  command: CommandOf<'closeTabs'>,
  context?: LayoutContext
): Applied {
  let next = model
  const closed: string[] = []
  const recorded: string[] = []
  const refused: RefusedClose[] = []
  const stopPtyIds: string[] = []
  const stoppedPtys: LayoutStoppedPty[] = []
  for (const tabId of command.tabIds) {
    const tab = findTab(next.workspaces[command.workspace]!, tabId)
    if (!tab) {
      closed.push(tabId)
      recorded.push(tabId)
      continue
    }
    if (!command.force && command.refusePinned && tab.isPinned) {
      refused.push({ tabId, code: 'tab_pinned' })
      continue
    }
    if (command.autoCloseSetup && !setupTabMayAutoClose(next.workspaces[command.workspace]!, tab)) {
      refused.push({ tabId, code: 'setup_tab_kept' })
      continue
    }
    if (!command.force && command.dirtyTabIds?.includes(tabId)) {
      refused.push({ tabId, code: 'editor_tab_has_unsaved_draft' })
      continue
    }
    const workspace = next.workspaces[command.workspace]!
    stopPtyIds.push(...boundPtyIds(workspace, tab))
    stoppedPtys.push(...boundStoppedPtys(workspace, tab))
    next = closeTab(next, command.workspace, tabId)
    closed.push(tabId)
    if (tab.kind === 'terminal') {
      recorded.push(tab.entityId)
    }
  }
  if (command.recordClose && context && recorded.length > 0) {
    next = recordClosedTerminalTabs(next, command.workspace, recorded, {
      reason: command.recordClose,
      closedAt: context.now()
    })
  }
  return applied(
    next,
    { closed, refused },
    { stopPtyIds, ...(stoppedPtys.length ? { stoppedPtys } : {}) }
  )
}

/** A finished Setup closes only while it is one unpinned pane and the workspace keeps another tab. */
function setupTabMayAutoClose(workspace: WorkspaceLayout, tab: LayoutTab): boolean {
  return (
    tab.kind === 'terminal' &&
    !tab.isPinned &&
    leafIdsOf(tab).length === 1 &&
    workspace.tabs.some((other) => other.id !== tab.id)
  )
}

function recordClosedTerminalTabs(
  model: WorkspaceLayoutModel,
  key: string,
  tabIds: readonly string[],
  record: LayoutClosedTab
): WorkspaceLayoutModel {
  const workspace = model.workspaces[key]!
  const closedTerminalTabs = { ...workspace.closedTerminalTabs }
  for (const tabId of tabIds) {
    closedTerminalTabs[tabId] = record
  }
  return withWorkspace(model, key, { ...workspace, closedTerminalTabs })
}

export function setTabProps(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setTabProps'>
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const tab = findTab(workspace, command.tabId)
  if (!tab) {
    return refuse('tab_not_found')
  }
  if ((command.clearLaunchAgent || command.viewMode !== undefined) && tab.kind !== 'terminal') {
    return refuse('invalid_params')
  }
  const props = {
    ...(command.color !== undefined ? { color: command.color } : {}),
    ...(command.isPinned !== undefined ? { isPinned: command.isPinned } : {}),
    ...(command.viewMode !== undefined ? { viewMode: command.viewMode } : {})
  }
  const next: LayoutTab =
    command.clearLaunchAgent && tab.kind === 'terminal'
      ? { ...tab, ...props, terminal: omitStoredFields(tab.terminal, ['launchAgent']) }
      : { ...tab, ...props }
  let updated = {
    ...workspace,
    tabs: workspace.tabs.map((entry) => (entry.id === tab.id ? next : entry))
  }
  if (command.isPinned !== undefined && command.isPinned !== (tab.isPinned === true)) {
    // Pinning moves the tab to the edge of the pinned run, as the tab bar does.
    updated = {
      ...updated,
      groups: updated.groups.map((group) =>
        group.tabOrder.includes(tab.id)
          ? { ...group, tabOrder: partitionPinnedTabOrder(group.tabOrder, updated.tabs, tab.id) }
          : group
      )
    }
  }
  return applied(withWorkspace(model, command.workspace, updated))
}

export function setChatPane(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setChatPane'>
): Applied {
  const tab = findTerminal(model.workspaces[command.workspace]!, command.tabId)
  if (!tab) {
    return refuse('tab_not_found')
  }
  if (command.leafId !== null && !layoutContainsLeafId(tab.panes.root, command.leafId)) {
    return refuse('pane_not_found')
  }
  const panes = omitStoredFields(tab.panes, ['chatLeafId'])
  return updateTab(model, command.workspace, {
    ...tab,
    panes: command.leafId === null ? panes : { ...panes, chatLeafId: command.leafId }
  })
}

export { placeContentTab, promotePreviewTab } from './workspace-layout-content-tab-placement'
