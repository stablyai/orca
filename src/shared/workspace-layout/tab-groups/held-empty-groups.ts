// Empty split groups live in main's memory only: saves drop them, so a profile never holds one.

import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import type { TabGroupLayoutNode } from './tab-types'
import type { WorkspaceLayout } from '../workspace-layout-model'

/** A workspace's empty groups and the tree that places them, as main last held it. */
export type HeldEmptyGroups = {
  groupIds: readonly string[]
  groupLayout: TabGroupLayoutNode
}

export function heldEmptyGroupsOf(workspace: WorkspaceLayout): HeldEmptyGroups | undefined {
  const groupIds = workspace.groups
    .filter((group) => group.tabOrder.length === 0)
    .map((group) => group.id)
  return groupIds.length > 0 && workspace.groupLayout
    ? { groupIds, groupLayout: workspace.groupLayout }
    : undefined
}

function sameTree(
  left: TabGroupLayoutNode | undefined,
  right: TabGroupLayoutNode | undefined
): boolean {
  if (!left || !right || left.type === 'leaf' || right.type === 'leaf') {
    return left?.type === 'leaf' && right?.type === 'leaf' && left.groupId === right.groupId
  }
  return (
    left.direction === right.direction &&
    sameTree(left.first, right.first) &&
    sameTree(left.second, right.second)
  )
}

/** Puts back the held empty groups when the saved groups are still the ones they were split from;
 *  any other write since (a close, an older build's save) wins and they are dropped. */
export function withHeldEmptyGroups(
  workspace: WorkspaceLayout,
  held: HeldEmptyGroups | undefined
): WorkspaceLayout {
  const first = workspace.groups[0]
  if (!held || !first) {
    return workspace
  }
  const saved = new Set(workspace.groups.map((group) => group.id))
  if (held.groupIds.some((id) => saved.has(id))) {
    return workspace
  }
  const current = workspace.groupLayout ?? { type: 'leaf' as const, groupId: first.id }
  if (!sameTree(pruneGroupLayout(held.groupLayout, saved), current)) {
    return workspace
  }
  return {
    ...workspace,
    groups: [...workspace.groups, ...held.groupIds.map((id) => ({ id, tabOrder: [] }))],
    groupLayout: held.groupLayout
  }
}
