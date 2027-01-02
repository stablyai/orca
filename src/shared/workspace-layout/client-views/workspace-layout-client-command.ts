import { movesWholeTab } from '../commands/workspace-layout-whole-tab-move'
import { draggedSplitRatio, evenSplitRatio } from '../tab-groups/tab-group-balance'
import type { TabGroupLayoutNode } from '../tab-groups/tab-types'
import {
  changedSplitRatios,
  splitRatioIntentAt,
  withGroupSplitRatios,
  type SplitRatioIntent
} from '../tab-groups/split-ratio-intents'
import { collectTabGroupLayoutGroupIds } from '../tab-groups/tab-group-moves'
import type {
  CommandOf,
  LayoutCommand,
  NewGroupSplit,
  RenameTabsCommand
} from '../workspace-layout-command-types'
import {
  seesWholeWorkspace,
  visibleGroupTree,
  visibleLayoutGroups,
  type LayoutClientVisibility
} from './workspace-layout-client-visibility'
import type { WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'

type GroupPlacement = {
  groupId?: string
  split?: NewGroupSplit
}

/** A command the sender may not give: it names a group hidden from it, as if the group were unknown. */
type ClientCommandRefusal = { readonly type: 'refused'; readonly code: 'group_not_found' }

const HIDDEN_GROUP: ClientCommandRefusal = { type: 'refused', code: 'group_not_found' }

/** A split beside the whole tree, so the new group sits at its root. */
function besideRoot(workspace: WorkspaceLayout): NewGroupSplit {
  const leaves = [
    ...collectTabGroupLayoutGroupIds(
      workspace.groupLayout ?? { type: 'leaf', groupId: workspace.groups[0]!.id }
    )
  ]
  return { besideGroupId: leaves[0]!, besideLastGroupId: leaves.at(-1)!, direction: 'right' }
}

/** Whether any of `ids` names a group of `workspace` that the sender is not shown. */
function namesHiddenGroup(
  workspace: WorkspaceLayout | undefined,
  visible: LayoutClientVisibility,
  ids: readonly (string | undefined)[]
): boolean {
  if (!workspace || seesWholeWorkspace(workspace, visible)) {
    return false
  }
  const shown = new Set(visibleLayoutGroups(workspace, visible).map((group) => group.id))
  return ids.some(
    (id) => id !== undefined && !shown.has(id) && workspace.groups.some((group) => group.id === id)
  )
}

function placement<C extends GroupPlacement>(
  workspace: WorkspaceLayout | undefined,
  command: C,
  visible: LayoutClientVisibility,
  /** Set for opens, which may create the group they name. */
  mintNewGroupId?: () => string
): C | ClientCommandRefusal {
  if (!workspace || seesWholeWorkspace(workspace, visible)) {
    return command
  }
  if (
    namesHiddenGroup(workspace, visible, [
      command.groupId,
      command.split?.besideGroupId,
      command.split?.besideLastGroupId
    ])
  ) {
    return HIDDEN_GROUP
  }
  const groups = visibleLayoutGroups(workspace, visible)
  // Every group is in other windows: an open makes a new group at the root, never lands in theirs;
  // any other placement has nowhere of the sender's own to go.
  // A named group here is the sender's drawn empty root, unknown to main.
  if (visible.group && !groups.length && workspace.groups.length) {
    return mintNewGroupId
      ? { ...command, groupId: command.groupId ?? mintNewGroupId(), split: besideRoot(workspace) }
      : HIDDEN_GROUP
  }
  const empty = !workspace.tabs.some(visible.tab)
  const first = groups[0] ?? workspace.groups[0]
  if (!first) {
    return command
  }
  if (command.split) {
    // Only an emptied projected root may stand in for a missing split anchor.
    if (!empty) {
      return command
    }
    const anchor = (id: string) =>
      workspace.groups.some((group) => group.id === id) ? id : first.id
    return {
      ...command,
      split: {
        ...command.split,
        besideGroupId: anchor(command.split.besideGroupId),
        ...(command.split.besideLastGroupId
          ? { besideLastGroupId: anchor(command.split.besideLastGroupId) }
          : {})
      }
    }
  }
  if (command.groupId && workspace.groups.some((group) => group.id === command.groupId)) {
    return command
  }
  // Unknown groups still refuse when the client has a nonempty layout.
  return command.groupId && !empty ? command : { ...command, groupId: first.id }
}

function sameGroupTree(left: TabGroupLayoutNode, right: TabGroupLayoutNode): boolean {
  return left.type === 'leaf' || right.type === 'leaf'
    ? left.type === 'leaf' && right.type === 'leaf' && left.groupId === right.groupId
    : left.direction === right.direction &&
        sameGroupTree(left.first, right.first) &&
        sameGroupTree(left.second, right.second)
}

function groupSplitAt(root: TabGroupLayoutNode, path: string) {
  let node = root
  for (const side of path ? path.split('.') : []) {
    if (node.type !== 'split') {
      return null
    }
    node = side === 'first' ? node.first : node.second
  }
  return node.type === 'split' ? node : null
}

function mapRatioIntents(
  canonical: TabGroupLayoutNode,
  visible: TabGroupLayoutNode,
  paths: ReadonlyMap<string, string>,
  intents: readonly SplitRatioIntent[]
): SplitRatioIntent[] | null {
  if (!withGroupSplitRatios(visible, intents)) {
    return null
  }
  const translated = intents.flatMap(({ path, ratio, split, drawn }) => {
    const full = paths.get(path)
    const intent = full === undefined ? null : splitRatioIntentAt(canonical, full, ratio)
    if (!intent) {
      return []
    }
    const held = groupSplitAt(canonical, full!)
    const shown = groupSplitAt(visible, path)
    if (held && shown && evenSplitRatio(held) !== evenSplitRatio(shown)) {
      intent.ratio = draggedSplitRatio(held, ratio)
    }
    const anchors =
      drawn ??
      (split && (split.first !== intent.split?.first || split.second !== intent.split?.second)
        ? { first: split.first, second: split.second }
        : undefined)
    return [{ ...intent, ...(anchors ? { drawn: anchors } : {}) }]
  })
  return translated.length === intents.length ? translated : null
}

/** Translate split-ratio intents drawn against the `visibleGroupIds` projection back into `canonical`. */
export function translateGroupRatioIntents(
  canonical: TabGroupLayoutNode | undefined,
  visibleGroupIds: ReadonlySet<string>,
  intents: readonly SplitRatioIntent[]
): SplitRatioIntent[] | null {
  if (!canonical) {
    return null
  }
  const paths = new Map<string, string>()
  const visible = visibleGroupTree(canonical, visibleGroupIds, paths)
  return visible ? mapRatioIntents(canonical, visible, paths, intents) : null
}

function ratios(
  workspace: WorkspaceLayout | undefined,
  command: CommandOf<'setGroupRatios'>,
  visible: LayoutClientVisibility
): CommandOf<'setGroupRatios'> {
  if (!workspace || seesWholeWorkspace(workspace, visible)) {
    return command
  }
  const paths = new Map<string, string>()
  const current =
    workspace?.groupLayout ??
    (workspace?.groups[0] && { type: 'leaf' as const, groupId: workspace.groups[0].id })
  const tree = visibleGroupTree(
    current,
    new Set(workspace ? visibleLayoutGroups(workspace, visible).map((group) => group.id) : []),
    paths
  )
  const changes =
    command.ratios ??
    (tree && command.groupLayout && sameGroupTree(tree, command.groupLayout)
      ? changedSplitRatios(tree, command.groupLayout)
      : undefined)
  if (!current || !tree || !changes) {
    return { ...command, groupLayout: undefined, ratios: undefined }
  }
  const translated = mapRatioIntents(current, tree, paths, changes)
  return translated
    ? { ...command, groupLayout: undefined, ratios: translated }
    : { ...command, groupLayout: undefined, ratios: undefined }
}

export function clientLayoutCommand(
  model: Pick<WorkspaceLayoutModel, 'workspaces'>,
  command: LayoutCommand,
  visible?: LayoutClientVisibility,
  mintId?: () => string
): LayoutCommand | ClientCommandRefusal
export function clientLayoutCommand(
  model: Pick<WorkspaceLayoutModel, 'workspaces'>,
  command: LayoutCommand | RenameTabsCommand,
  visible?: LayoutClientVisibility,
  mintId?: () => string
): LayoutCommand | RenameTabsCommand | ClientCommandRefusal
/** Classify every command; coordinates are resolved only against the model being mutated. `mintId`
 * names the group an open makes when the sender sees no group of the workspace. */
export function clientLayoutCommand(
  model: Pick<WorkspaceLayoutModel, 'workspaces'>,
  command: LayoutCommand | RenameTabsCommand,
  visible?: LayoutClientVisibility,
  mintId?: () => string
): LayoutCommand | RenameTabsCommand | ClientCommandRefusal {
  if (!visible) {
    return command
  }
  switch (command.type) {
    case 'createTerminalTab':
    case 'openEditorTab':
    case 'openSimulatorTab':
    case 'openBrowserTab':
    case 'openAgentSessionTab':
    case 'openRoomTab':
      return placement(model.workspaces[command.workspace], command, visible, mintId)
    case 'movePaneToTab': {
      const workspace = model.workspaces[command.workspace]
      const hidden = workspace?.tabs.some(
        (tab) => (tab.id === command.tabId || tab.id === command.targetTabId) && !visible.tab(tab)
      )
      return hidden ? HIDDEN_GROUP : command
    }
    case 'movePaneToNewTab': {
      const workspace = model.workspaces[command.workspace]
      const groupId =
        command.groupId ??
        workspace?.groups.find((group) => group.tabOrder.includes(command.tabId))?.id
      return placement(workspace, { ...command, groupId }, visible)
    }
    case 'moveTabToWorkspace':
      // A dropped tab names its place by tab and group; the sender's share is of the source workspace.
      return movesWholeTab(command)
        ? command
        : placement(model.workspaces[command.toWorkspace], command, visible)
    case 'moveTab':
    case 'moveTabs': {
      const resolved = placement(
        model.workspaces[command.workspace],
        { groupId: command.toGroupId },
        visible
      )
      return 'type' in resolved ? resolved : { ...command, toGroupId: resolved.groupId! }
    }
    case 'setGroupRatios':
      return ratios(model.workspaces[command.workspace], command, visible)
    case 'splitGroup':
      // The primitive evaluates visible cardinality without moving hidden siblings.
      return namesHiddenGroup(model.workspaces[command.workspace], visible, [command.besideGroupId])
        ? HIDDEN_GROUP
        : command
    case 'createEmptyGroup':
      return namesHiddenGroup(model.workspaces[command.workspace], visible, [
        command.split.besideGroupId,
        command.split.besideLastGroupId
      ])
        ? HIDDEN_GROUP
        : command
    case 'closeEmptyGroup':
    case 'renameTabs':
    case 'splitPane':
    case 'closePane':
    case 'closeTabs':
    case 'setPaneRatios':
    case 'movePane':
    case 'equalizePanes':
    case 'renameTab':
    case 'renamePane':
    case 'setPaneGrid':
    case 'releasePaneTerminal':
    case 'setTabProps':
    case 'setChatPane':
    case 'promotePreviewTab':
    case 'clearEditorFileUntitled':
    case 'renameEditorFiles':
    case 'openBrowserPage':
    case 'closeBrowserPage':
    case 'replaceTabContent':
    case 'setBrowserTabProfile':
    case 'startPane':
    case 'restartPane':
    case 'sleep':
    case 'wake':
    case 'setDefaultTabsApplied':
    case 'applyDefaultTabs':
      return command
  }
}
