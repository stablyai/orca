// Empty split groups live in main's memory only: saves drop them, so a profile never holds one. Each is
// held as where it sits beside saved groups, and placed again on load the way it was first placed.

import { withGroupBeside } from '../commands/workspace-layout-empty-group-commands'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { removeGroupLayoutLeaf } from './tab-group-layout-tree'
import type { TabGroupLayoutNode } from './tab-types'
import type { NewGroupSplit } from '../workspace-layout-command-types'
import type { WorkspaceLayout } from '../workspace-layout-model'

/** One empty group and its placement; no `split` only for a workspace's sole group. */
export type HeldEmptyGroup = {
  groupId: string
  split?: NewGroupSplit & { ratio?: number }
}

/** The workspace's empty groups, in the order that places them again. */
export function heldEmptyGroupsOf(workspace: WorkspaceLayout): readonly HeldEmptyGroup[] {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return []
  }
  const empty = workspace.groups.filter((group) => group.tabOrder.length === 0)
  if (empty.length === 0) {
    return []
  }
  const peeled: HeldEmptyGroup[] = []
  let tree: TabGroupLayoutNode | null =
    workspace.groupLayout ?? (workspace.groups[0] ? leaf(workspace.groups[0].id) : null)
  for (const group of empty.toReversed()) {
    const split = tree && splitOf(tree, group.id)
    if (split) {
      peeled.push({ groupId: group.id, split })
      tree = removeGroupLayoutLeaf(tree!, group.id)
    } else if (tree?.type === 'leaf' && tree.groupId === group.id) {
      // What is left is this group alone: the workspace's sole group.
      peeled.push({ groupId: group.id })
    }
  }
  return peeled.toReversed()
}

/** The workspace with each held group placed again; one whose anchor is gone is dropped. */
export function placeHeldEmptyGroups(
  workspace: WorkspaceLayout,
  held: readonly HeldEmptyGroup[] | undefined
): { workspace: WorkspaceLayout; kept: readonly HeldEmptyGroup[] } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { workspace, kept: [] }
  }
  let next = workspace
  const kept: HeldEmptyGroup[] = []
  for (const entry of held ?? []) {
    const group = { id: entry.groupId, tabOrder: [] }
    const holds = (id: string) => next.groups.some((existing) => existing.id === id)
    const anchored =
      !entry.split ||
      (holds(entry.split.besideGroupId) &&
        holds(entry.split.besideLastGroupId ?? entry.split.besideGroupId))
    const placed =
      holds(entry.groupId) || !anchored
        ? null
        : entry.split
          ? withGroupBeside(next, group, entry.split, entry.split.ratio)
          : next.groups.length === 0
            ? { ...next, groups: [group] }
            : null
    if (placed && typeof placed !== 'string') {
      next = placed
      kept.push(entry)
    }
  }
  return { workspace: next, kept }
}

function leaf(groupId: string): TabGroupLayoutNode {
  return { type: 'leaf', groupId }
}

/** Where a leaf sits: beside its sibling's first and last group, on its side, with the split's ratio. */
function splitOf(node: TabGroupLayoutNode, groupId: string): HeldEmptyGroup['split'] | null {
  if (node.type === 'leaf') {
    return null
  }
  const isFirst = node.first.type === 'leaf' && node.first.groupId === groupId
  const isSecond = node.second.type === 'leaf' && node.second.groupId === groupId
  if (!isFirst && !isSecond) {
    return splitOf(node.first, groupId) ?? splitOf(node.second, groupId)
  }
  const sibling = isFirst ? node.second : node.first
  const sides =
    node.direction === 'horizontal' ? (['left', 'right'] as const) : (['up', 'down'] as const)
  const besideGroupId = edge(sibling, 'first')
  const besideLastGroupId = edge(sibling, 'second')
  return {
    besideGroupId,
    ...(besideLastGroupId !== besideGroupId ? { besideLastGroupId } : {}),
    direction: sides[isFirst ? 0 : 1],
    ...(node.ratio !== undefined ? { ratio: node.ratio } : {})
  }
}

function edge(node: TabGroupLayoutNode, side: 'first' | 'second'): string {
  return node.type === 'leaf' ? node.groupId : edge(node[side], side)
}
