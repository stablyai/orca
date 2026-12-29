// Sizes a row or column of tab groups evenly when its groups change; every other split keeps its ratio.

import { translateGroupRatioIntents } from '../client-views/workspace-layout-client-command'
import {
  visibleGroupTree,
  visibleLayoutGroups,
  type LayoutClientVisibility
} from '../client-views/workspace-layout-client-visibility'
import type { WorkspaceLayout, WorkspaceLayoutModel } from '../workspace-layout-model'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { changedSplitRatios, withGroupSplitRatios } from './split-ratio-intents'
import { collectTabGroupLayoutGroupIds } from './tab-group-moves'
import type { TabGroupLayoutNode } from './tab-types'

type GroupSplit = Extract<TabGroupLayoutNode, { type: 'split' }>
type Direction = GroupSplit['direction']

function splitsAlong(node: TabGroupLayoutNode, direction: Direction): node is GroupSplit {
  return node.type === 'split' && node.direction === direction
}

/** The outermost split of each row and column. */
function rowsOf(node: TabGroupLayoutNode, around?: Direction): GroupSplit[] {
  if (node.type === 'leaf') {
    return []
  }
  const inner = [...rowsOf(node.first, node.direction), ...rowsOf(node.second, node.direction)]
  return node.direction === around ? inner : [node, ...inner]
}

/** How many share the row; a split across it counts as one. */
function rowLength(node: TabGroupLayoutNode, direction: Direction): number {
  return splitsAlong(node, direction)
    ? rowLength(node.first, direction) + rowLength(node.second, direction)
    : 1
}

/** The same splits, each place still holding one of its groups. */
function isSameRow(
  before: TabGroupLayoutNode,
  after: TabGroupLayoutNode,
  direction: Direction
): boolean {
  if (splitsAlong(before, direction) && splitsAlong(after, direction)) {
    return (
      isSameRow(before.first, after.first, direction) &&
      isSameRow(before.second, after.second, direction)
    )
  }
  if (splitsAlong(before, direction) || splitsAlong(after, direction)) {
    return false
  }
  const held = collectTabGroupLayoutGroupIds(before)
  return [...collectTabGroupLayoutGroupIds(after)].some((id) => held.has(id))
}

export function equalizeChangedGroups(
  before: TabGroupLayoutNode | undefined,
  after: TabGroupLayoutNode
): TabGroupLayoutNode {
  // A layout that arrives whole keeps its ratios.
  if (!before) {
    return after
  }
  const rows = rowsOf(before)
  const sized = (
    node: TabGroupLayoutNode,
    around?: { direction: Direction; kept: boolean }
  ): TabGroupLayoutNode => {
    if (node.type === 'leaf') {
      return node
    }
    const { direction } = node
    const kept =
      around?.direction === direction
        ? around.kept
        : rows.some((row) => row.direction === direction && isSameRow(row, node, direction))
    const next = {
      ...node,
      first: sized(node.first, { direction, kept }),
      second: sized(node.second, { direction, kept })
    }
    return kept
      ? next
      : { ...next, ratio: rowLength(node.first, direction) / rowLength(node, direction) }
  }
  return sized(after)
}

/** The same in one view, which compares the rows it shows. */
function equalizeInView(
  before: TabGroupLayoutNode | undefined,
  after: TabGroupLayoutNode,
  shownBefore: ReadonlySet<string>,
  shown: ReadonlySet<string>
): TabGroupLayoutNode {
  const tree = visibleGroupTree(after, shown)
  const sized = tree && equalizeChangedGroups(visibleGroupTree(before, shownBefore), tree)
  const ratios = sized && translateGroupRatioIntents(after, shown, changedSplitRatios(tree, sized))
  return (ratios && withGroupSplitRatios(after, ratios)) ?? after
}

/** `after` with the groups a command changed sized evenly in each of `views`. */
export function withChangedGroupsEqualized(
  before: WorkspaceLayoutModel,
  after: WorkspaceLayoutModel,
  views: readonly LayoutClientVisibility[]
): WorkspaceLayoutModel {
  const equalized = Object.entries(after.workspaces).flatMap(([key, workspace]) => {
    const previous = before.workspaces[key]
    const { groupLayout } = workspace
    if (!groupLayout || groupLayout === previous?.groupLayout) {
      return []
    }
    const next = views.reduce((layout, view) => {
      const shownIn = (side?: WorkspaceLayout): Set<string> =>
        new Set(side && visibleLayoutGroups(side, view).map((group) => group.id))
      return equalizeInView(previous?.groupLayout, layout, shownIn(previous), shownIn(workspace))
    }, groupLayout)
    return next === groupLayout ? [] : [[key, { ...workspace, groupLayout: next }] as const]
  })
  return equalized.length === 0
    ? after
    : { ...after, workspaces: { ...after.workspaces, ...Object.fromEntries(equalized) } }
}

/** The same for a saved tree, which an exited terminal's group leaves without a command. */
export function withSavedGroupsEqualized(
  before: WorkspaceSessionState,
  after: WorkspaceSessionState,
  workspaceKey: string,
  views: readonly LayoutClientVisibility[]
): WorkspaceSessionState {
  const previous = before.tabGroupLayouts?.[workspaceKey]
  const layout = after.tabGroupLayouts?.[workspaceKey]
  if (!layout || layout === previous) {
    return after
  }
  const ids = [...collectTabGroupLayoutGroupIds(previous)]
  const next = views.reduce((tree, view) => {
    const shown = new Set(ids.filter((id) => view.group?.(id) ?? true))
    return equalizeInView(previous, tree, shown, shown)
  }, layout)
  return { ...after, tabGroupLayouts: { ...after.tabGroupLayouts, [workspaceKey]: next } }
}
