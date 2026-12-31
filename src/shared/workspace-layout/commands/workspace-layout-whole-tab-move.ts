// A person's move of a terminal, chat or browser tab to another workspace: ids stay, so what is keyed by them follows.

import {
  applied,
  findTab,
  leafIdsOf,
  placeNewTab,
  refuse,
  workspaceOrEmpty,
  type Applied
} from './workspace-layout-command-steps'
import { removeTabFromWorkspace, withWorkspace } from './workspace-layout-removal'
import { splitGroup } from './workspace-layout-group-commands'
import { pinnedRunEnd } from '../tab-groups/tab-order'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import type {
  LayoutLeaf,
  LayoutTab,
  WorkspaceLayout,
  WorkspaceLayoutModel
} from '../workspace-layout-model'

type WorkspaceMove = CommandOf<'moveTabToWorkspace'>

export const WHOLE_TAB_KINDS: ReadonlySet<LayoutTab['kind']> = new Set<LayoutTab['kind']>([
  'terminal',
  'agent-session',
  'browser'
])

export function movesWholeTab(command: Pick<WorkspaceMove, 'tabs' | 'file'>): boolean {
  const [move] = command.tabs
  return (
    command.tabs.length === 1 &&
    !command.file &&
    move !== undefined &&
    move.view === undefined &&
    move.tabId === move.newTabId
  )
}

export function tabsById(workspace: WorkspaceLayout): Map<string, LayoutTab> {
  return new Map(workspace.tabs.map((tab) => [tab.id, tab]))
}

function takeTerminalLeaves(
  source: WorkspaceLayout,
  target: WorkspaceLayout,
  leafIds: readonly string[]
): { source: WorkspaceLayout; target: WorkspaceLayout } {
  const left = { ...source.leaves }
  const taken: Record<string, LayoutLeaf> = { ...target.leaves }
  for (const leafId of leafIds) {
    const leaf = left[leafId]
    delete left[leafId]
    if (leaf) {
      const { movedPtyId: _moved, ...kept } = leaf
      taken[leafId] = leaf.ptyId ? { ...kept, movedPtyId: leaf.ptyId } : kept
    }
  }
  return { source: { ...source, leaves: left }, target: { ...target, leaves: taken } }
}

export function moveWholeTab(
  model: WorkspaceLayoutModel,
  command: WorkspaceMove,
  context: LayoutContext
): Applied {
  const { workspace: fromKey, toWorkspace: toKey } = command
  const [move] = command.tabs
  const from = model.workspaces[fromKey]
  const tab = from && move && findTab(from, move.tabId)
  if (!from || !move || !tab) {
    return refuse(from ? 'tab_not_found' : 'workspace_not_found')
  }
  if (fromKey === toKey || tab.entityId !== move.newEntityId) {
    return refuse('invalid_params')
  }
  let source = from
  let target = workspaceOrEmpty(model, toKey)
  const group = target.groups.find((entry) => entry.id === command.groupId) ?? target.groups[0]
  if (command.splitSide && group?.id !== command.groupId) {
    return refuse('group_not_found')
  }
  // An empty group has nothing to split from: the tab fills it.
  const splitSide = group?.tabOrder.length ? command.splitSide : undefined
  let moved = tab
  if (tab.kind === 'terminal') {
    const leafIds = leafIdsOf(tab)
    if (leafIds.some((leafId) => target.leaves?.[leafId])) {
      return refuse('tab_exists')
    }
    ;({ source, target } = takeTerminalLeaves(source, target, leafIds))
    if (move.startupCwd && !tab.terminal.startupCwd) {
      moved = { ...tab, terminal: { ...tab.terminal, startupCwd: move.startupCwd } }
    }
  }
  if (tab.kind === 'browser') {
    const row = source.browserTabs?.find((entry) => entry.id === tab.entityId)
    // Its page lives in one computer's window, which a workspace elsewhere cannot show.
    if (row?.clientHost) {
      return refuse('tab_busy')
    }
    if (row) {
      source = {
        ...source,
        browserTabs: source.browserTabs?.filter((entry) => entry.id !== row.id)
      }
      target = { ...target, browserTabs: [...(target.browserTabs ?? []), row] }
    }
  }
  source = removeTabFromWorkspace(source, tab.id)
  const { visibility: _sourceShare, ...unshared } = context
  const after = command.afterTabId
  target = placeNewTab(
    target,
    toKey,
    moved,
    {
      groupId: group?.id ?? command.groupId,
      ...(after === null
        ? { index: moved.isPinned ? 0 : pinnedRunEnd(group?.tabOrder ?? [], tabsById(target)) }
        : after && group?.tabOrder.includes(after)
          ? { afterTabId: after }
          : {})
    },
    unshared
  )
  const next = withWorkspace(withWorkspace(model, fromKey, source), toKey, target)
  const landedIn = target.groups.find((entry) => entry.tabOrder.includes(tab.id))!.id
  if (!splitSide) {
    return applied(next, { tabId: tab.id, groupId: landedIn })
  }
  const split = splitGroup(
    next,
    {
      type: 'splitGroup',
      workspace: toKey,
      tabId: tab.id,
      besideGroupId: landedIn,
      direction: splitSide
    },
    unshared
  )
  return split.ok
    ? applied(split.model, { tabId: tab.id, groupId: split.result.groupId ?? landedIn })
    : split
}
