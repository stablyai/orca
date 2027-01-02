import { filterRecord, omitStoredFields, withoutKey } from '../persistence/stored-record-fields'
import { canReplacePreviewContentType, partitionPinnedTabOrder } from '../tab-groups/tab-order'
import { getNextTerminalOrdinal } from '../terminal-topology/terminal-tab-ordinal'
import { withClosedTabs } from '../terminal-surfaces/closed-terminal-tab-tombstones'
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
  type Applied,
  type TabPlacement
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
  type LayoutContentTab,
  type LayoutTab,
  type LayoutTerminalTab,
  type WorkspaceLayout,
  type WorkspaceLayoutModel
} from '../workspace-layout-model'
import { admitsInitialSurface } from './workspace-layout-initial-surface'
import { adoptedLeaf, appliedHeldAdoption } from './workspace-layout-terminal-adoption'
import { closeTabRefusal, removeTabFromWorkspace, withWorkspace } from './workspace-layout-removal'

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
    terminals.map((tab) => ({ defaultTitle: tab.terminal.defaultTitle, title: '' })),
    command.usedOrdinals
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
    const workspace = next.workspaces[command.workspace]!
    const tab = findTab(workspace, tabId)
    if (!tab) {
      closed.push(tabId)
      recorded.push(tabId)
      continue
    }
    const refusal = closeTabRefusal(workspace, tab, command)
    if (refusal) {
      refused.push({ tabId, code: refusal })
      continue
    }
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

function recordClosedTerminalTabs(
  model: WorkspaceLayoutModel,
  key: string,
  tabIds: readonly string[],
  record: LayoutClosedTab
): WorkspaceLayoutModel {
  const workspace = model.workspaces[key]!
  const closedTerminalTabs = withClosedTabs(workspace.closedTerminalTabs, tabIds, record)
  return withWorkspace(model, key, { ...workspace, closedTerminalTabs })
}

export function setTabProps(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setTabProps'>,
  context?: Pick<LayoutContext, 'leadChatOf'>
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
    // Pinning moves the tab to the edge of the pinned run, as the tab bar does; a bot's Home stays first.
    const leadChat = context?.leadChatOf?.(command.workspace)
    const lead = leadChat
      ? updated.tabs.find((entry) => entry.kind === 'agent-session' && entry.entityId === leadChat)
      : undefined
    updated = {
      ...updated,
      groups: updated.groups.map((group) =>
        group.tabOrder.includes(tab.id)
          ? {
              ...group,
              tabOrder: partitionPinnedTabOrder(group.tabOrder, updated.tabs, tab.id, lead?.id)
            }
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

export function promotePreviewTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'promotePreviewTab'>
): Applied {
  const tab = findTab(model.workspaces[command.workspace]!, command.tabId)
  if (!tab) {
    return refuse('tab_not_found')
  }
  const promoted = { ...tab }
  delete promoted.isPreview
  return updateTab(model, command.workspace, promoted)
}

/** Place the new tab before closing its compatible preview so the group survives. A preview holding an unsaved draft (dirtyTabIds) is skipped for the next one, so a refused promotion does not pile previews up. */
export function placeContentTab(
  model: WorkspaceLayoutModel,
  key: string,
  tab: LayoutContentTab,
  placement: TabPlacement & { dirtyTabIds?: string[]; replacePreviewTabId?: string | null },
  context: LayoutContext
): { model: WorkspaceLayoutModel; refused: RefusedClose[] } {
  const workspace = workspaceOrEmpty(model, key)
  // A host's open names no group; a window's names one from main's own frame.
  const group =
    workspace.groups.find((entry) => entry.id === placement.groupId) ?? workspace.groups[0]
  const isReplaceablePreview = (entry: LayoutTab): boolean =>
    Boolean(
      entry.isPreview &&
      !entry.isPinned &&
      (!context.visibility || context.visibility.tab(entry)) &&
      canReplacePreviewContentType(tab.kind, entry.kind) &&
      !closeTabRefusal(workspace, entry, { dirtyTabIds: placement.dirtyTabIds })
    )
  // A pinned preview awaits its promotion (a second round trip after the pin): never replace it.
  const preview = !tab.isPreview
    ? undefined
    : placement.replacePreviewTabId === null
      ? undefined
      : placement.replacePreviewTabId !== undefined
        ? workspace.tabs.find(
            (entry) => entry.id === placement.replacePreviewTabId && isReplaceablePreview(entry)
          )
        : workspace.tabs.find(
            (entry) => group?.tabOrder.includes(entry.id) && isReplaceablePreview(entry)
          )
  const targetGroup =
    !placement.groupId && preview
      ? (workspace.groups.find((entry) => entry.tabOrder.includes(preview.id)) ?? group)
      : group
  const placed = withWorkspace(
    model,
    key,
    placeNewTab(
      workspace,
      key,
      tab,
      {
        groupId: targetGroup?.id ?? placement.groupId,
        afterTabId: placement.afterTabId,
        index: placement.index
      },
      context,
      preview?.id
    )
  )
  if (!preview) {
    return { model: placed, refused: [] }
  }
  const closing = closeTabs(placed, {
    type: 'closeTabs',
    workspace: key,
    tabIds: [preview.id],
    dirtyTabIds: placement.dirtyTabIds
  })
  return closing.ok
    ? { model: closing.model, refused: closing.result.refused ?? [] }
    : { model: placed, refused: [] }
}
