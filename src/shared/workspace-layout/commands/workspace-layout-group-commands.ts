// Share headless group moves with the runtime. Create each split group with its tab atomically, or empty (workspace-layout-empty-group-commands).

import {
  canonicalTabGap,
  type LayoutClientVisibility
} from '../client-views/workspace-layout-client-visibility'
import { drawnRatioAnchorsVisible } from '../client-views/workspace-layout-drawn-ratio-anchors'
import type { TabGroupLayoutNode } from '../tab-groups/tab-types'
import {
  buildHeadlessTabGroupMove,
  buildHeadlessTabGroupSplit
} from '../tab-groups/tab-group-moves'
import { moveGroupLeafBeside } from '../tab-groups/tab-group-layout-tree'
import { withNewGroup } from './workspace-layout-empty-group-commands'
import {
  applied,
  findTab,
  refuse,
  workspaceOrEmpty,
  type Applied
} from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import type { LayoutGroup, WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import { withWorkspace } from './workspace-layout-removal'
import { groupShowsTabFile } from '../editor-tabs/workspace-layout-workspace-move'
import { withGroupSplitRatios } from '../tab-groups/split-ratio-intents'
import {
  tabFolderOf,
  withDroppedTabFolderMembership,
  withMovedTabFolderMembership
} from '../tab-groups/tab-folders'

function sourceGroupOf(workspace: WorkspaceLayout, tabId: string) {
  return findTab(workspace, tabId)
    ? workspace.groups.find((group) => group.tabOrder.includes(tabId))
    : undefined
}

/** The anchor's slot when it is in the target group (without the moved tab), else `index`. */
function anchoredMoveIndex(targetOrder: readonly string[], command: CommandOf<'moveTab'>): number {
  if (command.afterTabId === null) {
    return 0
  }
  const at = command.afterTabId === undefined ? -1 : targetOrder.indexOf(command.afterTabId)
  return at === -1 ? command.index : at + 1
}

export function moveTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'moveTab'>,
  context: LayoutContext
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const source = sourceGroupOf(workspace, command.tabId)
  if (!source) {
    return refuse('tab_not_found')
  }
  const target = workspace.groups.find((group) => group.id === command.toGroupId)
  if (!target) {
    return refuse('group_not_found')
  }
  const order = target.tabOrder.filter((id) => id !== command.tabId)
  const visibleIds = context.visibility
    ? new Set(workspace.tabs.filter(context.visibility.tab).map((tab) => tab.id))
    : undefined
  const shown = visibleIds ? order.filter((id) => visibleIds.has(id)) : order
  const index = canonicalTabGap(
    order,
    workspace.tabs,
    anchoredMoveIndex(shown, command),
    context.visibility
  )
  if (source.id === command.toGroupId) {
    const tabOrder = source.tabOrder.filter((id) => id !== command.tabId)
    tabOrder.splice(Math.max(0, Math.min(index, tabOrder.length)), 0, command.tabId)
    const previousFolderId = tabFolderOf(source, command.tabId)?.id
    const groups = workspace.groups.map((group) =>
      group.id === source.id
        ? withMovedMembership({ ...group, tabOrder }, command, previousFolderId)
        : group
    )
    return applied(
      withWorkspace(model, command.workspace, withMovedPin({ ...workspace, groups }, command))
    )
  }
  const tab = findTab(workspace, command.tabId)
  if (tab && groupShowsTabFile(workspace, command.toGroupId, tab)) {
    return refuse('tab_exists')
  }
  const moved = buildHeadlessTabGroupMove({
    groups: workspace.groups,
    layout: workspace.groupLayout,
    tabId: command.tabId,
    targetGroupId: command.toGroupId,
    index
  })
  if (!moved) {
    return refuse('invalid_params')
  }
  const groups = moved.groups.map((group) =>
    group.id === command.toGroupId ? withMovedMembership(group, command, undefined) : group
  )
  return applied(
    withWorkspace(
      model,
      command.workspace,
      withMovedPin({ ...workspace, groups, groupLayout: moved.layout ?? undefined }, command)
    )
  )
}

/** The row the window dropped the tab in decides its folder; without one, its new neighbors do. */
function withMovedMembership(
  group: LayoutGroup,
  command: CommandOf<'moveTab'>,
  previousFolderId: string | undefined
): LayoutGroup {
  return command.tabFolderId === undefined
    ? withMovedTabFolderMembership(group, command.tabId, previousFolderId)
    : withDroppedTabFolderMembership(group, command.tabId, command.tabFolderId)
}

/** Each step as its own `moveTab`, in order; any refusal refuses the whole reorder. */
export function moveTabs(
  model: WorkspaceLayoutModel,
  command: CommandOf<'moveTabs'>,
  context: LayoutContext
): Applied {
  let next = model
  for (const step of command.moves) {
    const moved = moveTab(
      next,
      { type: 'moveTab', workspace: command.workspace, toGroupId: command.toGroupId, ...step },
      context
    )
    if (!moved.ok) {
      return moved
    }
    next = moved.model
  }
  return applied(next)
}

/** Apply the moved pin at the requested slot without re-sorting pinned tabs. */
function withMovedPin(workspace: WorkspaceLayout, command: CommandOf<'moveTab'>): WorkspaceLayout {
  const { isPinned } = command
  if (isPinned === undefined) {
    return workspace
  }
  return {
    ...workspace,
    tabs: workspace.tabs.map((tab) => (tab.id === command.tabId ? { ...tab, isPinned } : tab))
  }
}

export function splitGroup(
  model: WorkspaceLayoutModel,
  command: CommandOf<'splitGroup'>,
  context: LayoutContext
): Applied {
  const workspace = model.workspaces[command.workspace]!
  const source = sourceGroupOf(workspace, command.tabId)
  if (!source) {
    return refuse('tab_not_found')
  }
  if (!workspace.groups.some((group) => group.id === command.besideGroupId)) {
    return refuse('group_not_found')
  }
  if (context.visibility && source.id === command.besideGroupId) {
    const visibleIds = new Set(workspace.tabs.filter(context.visibility.tab).map((tab) => tab.id))
    if (source.tabOrder.filter((id) => visibleIds.has(id)).length === 1) {
      return refuse('invalid_params')
    }
  }
  if (source.tabOrder.length === 1 && source.id !== command.besideGroupId) {
    // Moving a group’s sole tab beside another group preserves the source group ID.
    const groupLayout = moveGroupLeafBeside(
      workspace.groupLayout ?? { type: 'leaf', groupId: source.id },
      source.id,
      command.besideGroupId,
      command.direction
    )
    return applied(withWorkspace(model, command.workspace, { ...workspace, groupLayout }), {
      groupId: source.id
    })
  }
  const split = buildHeadlessTabGroupSplit({
    groups: workspace.groups,
    layout: workspace.groupLayout,
    tabId: command.tabId,
    targetGroupId: command.besideGroupId,
    splitDirection: command.direction,
    newGroupId: context.mintId()
  })
  if (!split) {
    // Splitting a group's only tab off itself would leave nothing behind.
    return refuse('invalid_params')
  }
  return applied(
    withWorkspace(model, command.workspace, {
      ...workspace,
      groups: split.groups,
      groupLayout: split.layout
    }),
    {
      groupId: split.newGroupId
    }
  )
}

function sameGroupsIgnoringRatios(left: TabGroupLayoutNode, right: TabGroupLayoutNode): boolean {
  if (left.type === 'leaf' || right.type === 'leaf') {
    return left.type === 'leaf' && right.type === 'leaf' && left.groupId === right.groupId
  }
  return (
    left.direction === right.direction &&
    sameGroupsIgnoringRatios(left.first, right.first) &&
    sameGroupsIgnoringRatios(left.second, right.second)
  )
}

export function setGroupRatios(
  model: WorkspaceLayoutModel,
  command: CommandOf<'setGroupRatios'>,
  visible?: LayoutClientVisibility
): Applied {
  const workspace = model.workspaces[command.workspace]!
  if (command.ratios && !drawnRatioAnchorsVisible(workspace, command.ratios, visible)) {
    return refuse('group_set_changed')
  }
  const first = workspace.groups[0]
  const current = workspace.groupLayout ?? (first && { type: 'leaf' as const, groupId: first.id })
  const groupLayout = !current
    ? null
    : command.ratios
      ? withGroupSplitRatios(current, command.ratios)
      : command.groupLayout && sameGroupsIgnoringRatios(current, command.groupLayout)
        ? command.groupLayout
        : null
  if (!groupLayout) {
    return refuse('group_set_changed')
  }
  return applied(withWorkspace(model, command.workspace, { ...workspace, groupLayout }))
}

type NewGroupOpen = CommandOf<
  | 'createTerminalTab'
  | 'openEditorTab'
  | 'openBrowserTab'
  | 'openAgentSessionTab'
  | 'openSimulatorTab'
  | 'openRoomTab'
>

/** Open into the named group or create it beside the split target atomically. A group already held by main takes the open without splitting. */
export function openInNewGroup(
  model: WorkspaceLayoutModel,
  command: NewGroupOpen,
  open: (model: WorkspaceLayoutModel) => Applied
): Applied {
  const split = command.split
  if (!split) {
    return open(model)
  }
  const workspaces = Object.values(model.workspaces)
  // Let open handle repeated or occupied tab IDs.
  if (
    command.tabId &&
    workspaces.some((entry) => entry.tabs.some((tab) => tab.id === command.tabId))
  ) {
    return open(model)
  }
  const groupId = command.groupId
  if (!groupId) {
    return refuse('invalid_params')
  }
  // A group main still holds may be absent from the window’s view.
  if (workspaceOrEmpty(model, command.workspace).groups.some((group) => group.id === groupId)) {
    return open(model)
  }
  const withGroup = withNewGroup(model, command.workspace, groupId, split)
  if (!withGroup.ok) {
    return withGroup
  }
  const opened = open(withGroup.model)
  if (!opened.ok) {
    return opened
  }
  const filled = opened.model.workspaces[command.workspace]?.groups.some(
    (group) => group.id === groupId && group.tabOrder.length > 0
  )
  // An open that places no tab must not leave an empty group.
  return filled ? opened : applied(model, opened.result)
}
