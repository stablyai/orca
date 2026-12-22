// Where a CLI open with `--split` puts its tab in main's layout.

import { parsePaneKey } from '../stable-pane-id'
import { layoutContainsLeafId } from '../terminal-topology/terminal-pane-tree'
import type { GroupSide, NewGroupSplit } from '../workspace-layout-command-types'
import type { WorkspaceLayout } from '../workspace-layout-model'
import { collectTabGroupLayoutGroupIds } from './tab-group-moves'
import { toVisibleTabType, type TabContentType, type TabGroupLayoutNode } from './tab-types'

export type TabSplit = {
  direction: GroupSide
  /** The pane the command ran in; without one in this workspace the split goes beside the active pane. */
  callerPaneKey?: string
}

function callerGroupId(
  workspace: WorkspaceLayout,
  paneKey: string | undefined
): string | undefined {
  const leafId = paneKey ? parsePaneKey(paneKey)?.leafId : undefined
  const tab =
    leafId &&
    workspace.tabs.find(
      (entry) => entry.kind === 'terminal' && layoutContainsLeafId(entry.panes.root, leafId)
    )
  return tab ? workspace.groups.find((group) => group.tabOrder.includes(tab.id))?.id : undefined
}

/** The groups on that side of `groupId`, nearest first. */
function groupIdsBeside(
  node: TabGroupLayoutNode | undefined,
  groupId: string,
  side: GroupSide
): string[] {
  if (node?.type !== 'split') {
    return []
  }
  const first = [...collectTabGroupLayoutGroupIds(node.first)]
  const second = [...collectTabGroupLayoutGroupIds(node.second)]
  const inFirst = first.includes(groupId)
  if (!inFirst && !second.includes(groupId)) {
    return []
  }
  const nearer = groupIdsBeside(inFirst ? node.first : node.second, groupId, side)
  const axis = side === 'left' || side === 'right' ? 'horizontal' : 'vertical'
  const after = side === 'right' || side === 'down'
  if (node.direction !== axis || inFirst !== after) {
    return nearer
  }
  return [...nearer, ...(after ? second : first.toReversed())]
}

/** Tabs that share a split pane: terminals with chats, files with pages, any other sort by itself. */
function tabSort(kind: TabContentType): string {
  const visible = toVisibleTabType(kind)
  if (visible === 'agent-session') {
    return 'terminal'
  }
  return visible === 'browser' ? 'editor' : visible
}

/**
 * A pane already on that side takes the tab when it holds only the same sort of tab (sessions, or
 * files and pages), so repeated opens don't keep halving the caller's pane. Null: nothing to split.
 */
export function tabSplitPlacement({
  workspace,
  split,
  opens,
  activeGroupId,
  newGroupId,
  drawnTogether
}: {
  workspace: WorkspaceLayout
  split: TabSplit
  opens: TabContentType
  activeGroupId: string | undefined
  newGroupId: string
  /** Whether one window shows both groups; another window's pane is not beside this one. */
  drawnTogether: (groupId: string, otherId: string) => boolean
}): { groupId: string; split?: NewGroupSplit } | null {
  const source =
    callerGroupId(workspace, split.callerPaneKey) ??
    (workspace.groups.find((group) => group.id === activeGroupId) ?? workspace.groups[0])?.id
  if (!source) {
    return null
  }
  const kinds = new Map(workspace.tabs.map((tab) => [tab.id, tab.kind]))
  const joins = groupIdsBeside(workspace.groupLayout, source, split.direction).find((groupId) => {
    const group = workspace.groups.find((entry) => entry.id === groupId)
    return (
      group?.tabOrder.every((tabId) => {
        const kind = kinds.get(tabId)
        return !kind || tabSort(kind) === tabSort(opens)
      }) && drawnTogether(source, groupId)
    )
  })
  return joins
    ? { groupId: joins }
    : { groupId: newGroupId, split: { besideGroupId: source, direction: split.direction } }
}
