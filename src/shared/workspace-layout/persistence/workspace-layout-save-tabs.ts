// Derive legacy terminal rows, tab-bar entries and all order fields from the canonical layout order.

import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Tab } from '../tab-groups/tab-types'
import type { TerminalLayoutSnapshot, TerminalTab } from '../terminal-tab-types'
import { pickStoredFields, setSafeProp } from './stored-record-fields'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import type { DesktopLayoutView, LayoutContentFacts } from './workspace-layout-beside'
import type {
  LayoutLeaf,
  LayoutTab,
  LayoutTerminalTab,
  WorkspaceLayout
} from '../workspace-layout-model'
import { markdownPreviewLabel } from '../editor-tabs/markdown-preview-file-id'
import { tabExecutionHostId } from '../editor-tabs/workspace-layout-tab-host'

const SHARED_OPTIONAL_FIELDS = [
  'aiVaultTitle',
  'quickCommandLabel',
  'isPinned',
  'viewMode'
] as const

export type WorkspaceSaveScope = {
  workspaceKey: string
  worktreeId: string
  hostId: ExecutionHostId
  workspace: Pick<WorkspaceLayout, 'worktreeId' | 'tabs' | 'editorFiles' | 'editorViews'>
  leaves: Readonly<Record<string, LayoutLeaf>>
  facts: Pick<LayoutContentFacts, 'tabLabels' | 'terminalRows' | 'scrollback' | 'browserTabs'>
  view: DesktopLayoutView
}

/** The row's terminal: the focused pane's, else the first bound pane's, else none. */
function rowPtyId(tab: LayoutTerminalTab, scope: WorkspaceSaveScope): string | null {
  const leafIds = collectLayoutLeafIdsInOrder(tab.panes.root)
  const focused = scope.view.panes[tab.entityId]?.activeLeafId
  const bound = [...(focused && leafIds.includes(focused) ? [focused] : []), ...leafIds].find(
    (leafId) => scope.leaves[leafId]?.ptyId !== undefined
  )
  return bound === undefined ? null : scope.leaves[bound]!.ptyId!
}

/** The one live title, written as both the row title and the tab-bar label. */
function terminalTitle(
  tab: LayoutTerminalTab,
  facts: Pick<LayoutContentFacts, 'terminalRows'>
): string {
  return (
    facts.terminalRows[tab.entityId]?.title ?? tab.customTitle ?? tab.terminal.defaultTitle ?? ''
  )
}

export function saveTerminalRow(
  tab: LayoutTerminalTab,
  sortOrder: number,
  scope: WorkspaceSaveScope
): TerminalTab {
  const row = scope.facts.terminalRows[tab.entityId]
  return {
    id: tab.entityId,
    ptyId: rowPtyId(tab, scope),
    title: terminalTitle(tab, scope.facts),
    ...pickStoredFields(tab.terminal, ['defaultTitle']),
    worktreeId: scope.worktreeId,
    ...(tab.generatedTitle !== undefined ? { generatedTitle: tab.generatedTitle } : {}),
    ...pickStoredFields(tab, SHARED_OPTIONAL_FIELDS),
    customTitle: tab.customTitle,
    color: tab.color,
    sortOrder,
    createdAt: tab.createdAt,
    ...pickStoredFields(row ?? {}, ['generation']),
    ...pickStoredFields(tab.terminal, [
      'shellOverride',
      'forceHostRuntime',
      'startupCwd',
      'launchAgent',
      'customTerminalAgentId'
    ]),
    ...(tab.terminal.customTerminalAgentId ? { viewMode: 'terminal' as const } : {})
  }
}

export function saveTabBarEntry(
  tab: LayoutTab,
  placement: { groupId: string; sortOrder: number },
  scope: WorkspaceSaveScope
): Tab {
  const { workspaceKey, facts } = scope
  const view = scope.workspace.editorViews?.[tab.id]
  const label =
    tab.kind === 'terminal'
      ? terminalTitle(tab, facts)
      : facts.tabLabels[workspaceKey]?.[tab.id] ||
        // A paired client's open brings no label, and a restart reads a folder's relative path from it.
        (view?.view.mode === 'markdown-preview' ? markdownPreviewLabel(view.file.relativePath) : '')
  const lastFocusedAt = scope.view.lastFocusedAt[workspaceKey]?.[tab.id]
  return {
    id: tab.id,
    entityId: tab.entityId,
    groupId: placement.groupId,
    worktreeId: scope.worktreeId,
    executionHostId: tabExecutionHostId(tab, scope.workspace, scope.hostId),
    contentType: tab.kind,
    label,
    ...(tab.generatedTitle !== undefined ? { generatedLabel: tab.generatedTitle } : {}),
    ...pickStoredFields(tab, SHARED_OPTIONAL_FIELDS),
    customLabel: tab.customTitle,
    color: tab.color,
    sortOrder: placement.sortOrder,
    createdAt: tab.createdAt,
    ...pickStoredFields(tab, ['isPreview', 'agentSessionAgent', 'sourceControlOwnerHostId']),
    ...(lastFocusedAt !== undefined ? { lastFocusedAt } : {})
  }
}

/** A focused or expanded pane that no longer exists falls back as today's writer does. */
export function saveTerminalLayout(
  tab: Pick<LayoutTerminalTab, 'entityId' | 'panes'>,
  scope: {
    leaves: WorkspaceSaveScope['leaves']
    facts: Pick<LayoutContentFacts, 'scrollback'>
    view: Pick<DesktopLayoutView, 'panes'>
  }
): TerminalLayoutSnapshot {
  const { panes } = tab
  const { leaves, facts } = scope
  const leafIds = collectLayoutLeafIdsInOrder(panes.root)
  const selection = scope.view.panes[tab.entityId]
  const activeLeafId = selection?.activeLeafId
  const expandedLeafId = selection?.expandedLeafId
  // Bindings persist even when empty. The other maps appear only with their first value.
  const ptyIdsByLeafId: Record<string, string> = {}
  let buffersByLeafId: TerminalLayoutSnapshot['buffersByLeafId']
  let scrollbackRefsByLeafId: TerminalLayoutSnapshot['scrollbackRefsByLeafId']
  let titlesByLeafId: TerminalLayoutSnapshot['titlesByLeafId']
  let lastGridsByLeafId: TerminalLayoutSnapshot['lastGridsByLeafId']
  let movedPtyIdsByLeafId: TerminalLayoutSnapshot['movedPtyIdsByLeafId']
  for (const leafId of leafIds) {
    const leaf = leaves[leafId]
    const scrollback = facts.scrollback[leafId]
    if (leaf?.ptyId !== undefined) {
      setSafeProp(ptyIdsByLeafId, leafId, leaf.ptyId)
    }
    if (scrollback?.buffer !== undefined) {
      buffersByLeafId ??= {}
      setSafeProp(buffersByLeafId, leafId, scrollback.buffer)
    }
    if (scrollback?.scrollbackRef !== undefined) {
      scrollbackRefsByLeafId ??= {}
      setSafeProp(scrollbackRefsByLeafId, leafId, scrollback.scrollbackRef)
    }
    if (leaf?.title !== undefined) {
      titlesByLeafId ??= {}
      setSafeProp(titlesByLeafId, leafId, leaf.title)
    }
    if (leaf?.lastGrid !== undefined) {
      lastGridsByLeafId ??= {}
      setSafeProp(lastGridsByLeafId, leafId, leaf.lastGrid)
    }
    if (leaf?.movedPtyId !== undefined) {
      movedPtyIdsByLeafId ??= {}
      setSafeProp(movedPtyIdsByLeafId, leafId, leaf.movedPtyId)
    }
  }
  return {
    root: panes.root,
    activeLeafId:
      activeLeafId !== undefined && (activeLeafId === null || leafIds.includes(activeLeafId))
        ? activeLeafId
        : (leafIds[0] ?? null),
    expandedLeafId: expandedLeafId && leafIds.includes(expandedLeafId) ? expandedLeafId : null,
    ...pickStoredFields(panes, ['chatLeafId']),
    ptyIdsByLeafId,
    ...(buffersByLeafId ? { buffersByLeafId } : {}),
    ...(scrollbackRefsByLeafId ? { scrollbackRefsByLeafId } : {}),
    ...(titlesByLeafId ? { titlesByLeafId } : {}),
    ...(lastGridsByLeafId ? { lastGridsByLeafId } : {}),
    ...(movedPtyIdsByLeafId ? { movedPtyIdsByLeafId } : {})
  }
}
