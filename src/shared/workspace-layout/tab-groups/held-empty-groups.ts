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
  const groupLayout = workspace.groupLayout ?? leafOf(workspace.groups[0]?.id)
  return groupIds.length > 0 && groupLayout ? { groupIds, groupLayout } : undefined
}

function leafOf(groupId: string | undefined): TabGroupLayoutNode | undefined {
  return groupId ? { type: 'leaf', groupId } : undefined
}

function sameTree(
  left: TabGroupLayoutNode | undefined,
  right: TabGroupLayoutNode | undefined
): boolean {
  if (!left || !right) {
    return left === right
  }
  if (left.type === 'leaf' || right.type === 'leaf') {
    return left.type === 'leaf' && right.type === 'leaf' && left.groupId === right.groupId
  }
  return (
    left.direction === right.direction &&
    sameTree(left.first, right.first) &&
    sameTree(left.second, right.second)
  )
}

/** Whether held empty groups still fit the saved groups: none of them was saved, and the held tree
 *  without them is the saved tree. A lone chooser fits a workspace with no saved group. */
export function heldEmptyGroupsFit(
  held: HeldEmptyGroups,
  savedGroupIds: readonly string[],
  savedTree: TabGroupLayoutNode | undefined
): boolean {
  const saved = new Set(savedGroupIds)
  return (
    !held.groupIds.some((id) => saved.has(id)) &&
    sameTree(pruneGroupLayout(held.groupLayout, saved), savedTree ?? leafOf(savedGroupIds[0]))
  )
}

/** Puts back the held empty groups while they fit the saved groups; any other write since (a close,
 *  an older build's save) wins and they are dropped. */
export function withHeldEmptyGroups(
  workspace: WorkspaceLayout,
  held: HeldEmptyGroups | undefined
): WorkspaceLayout {
  const savedIds = workspace.groups.map((group) => group.id)
  if (!held || !heldEmptyGroupsFit(held, savedIds, workspace.groupLayout)) {
    return workspace
  }
  return {
    ...workspace,
    groups: [...workspace.groups, ...held.groupIds.map((id) => ({ id, tabOrder: [] }))],
    groupLayout: held.groupLayout
  }
}
