import type { TabGroupLayoutNode, TabGroupSplitDirection } from './tab-types'
import { firstMainGroupId, floatingGroupIdOf } from '../../floating-tab-group'

export function buildSplitNode(
  existingGroupId: string,
  newGroupId: string,
  direction: 'horizontal' | 'vertical',
  position: 'first' | 'second'
): TabGroupLayoutNode {
  const existingLeaf: TabGroupLayoutNode = { type: 'leaf', groupId: existingGroupId }
  const newLeaf: TabGroupLayoutNode = { type: 'leaf', groupId: newGroupId }
  return {
    type: 'split',
    direction,
    first: position === 'first' ? newLeaf : existingLeaf,
    second: position === 'second' ? newLeaf : existingLeaf,
    ratio: 0.5
  }
}

export function replaceLeaf(
  root: TabGroupLayoutNode,
  targetGroupId: string,
  replacement: TabGroupLayoutNode
): TabGroupLayoutNode {
  if (root.type === 'leaf') {
    return root.groupId === targetGroupId ? replacement : root
  }
  return {
    ...root,
    first: replaceLeaf(root.first, targetGroupId, replacement),
    second: replaceLeaf(root.second, targetGroupId, replacement)
  }
}

export function updateSplitRatio(
  root: TabGroupLayoutNode,
  path: string[],
  ratio: number
): TabGroupLayoutNode {
  if (path.length === 0) {
    return root.type === 'split' ? { ...root, ratio } : root
  }
  if (root.type !== 'split') {
    return root
  }
  const [segment, ...rest] = path
  if (segment === 'first') {
    return { ...root, first: updateSplitRatio(root.first, rest, ratio) }
  }
  if (segment === 'second') {
    return { ...root, second: updateSplitRatio(root.second, rest, ratio) }
  }
  return root
}

function findFirstLeaf(root: TabGroupLayoutNode): string {
  return root.type === 'leaf' ? root.groupId : findFirstLeaf(root.first)
}

type LeafPlacement = {
  sibling: TabGroupLayoutNode
  direction: TabGroupSplitDirection
  isFirst: boolean
}

function findLeafPlacement(root: TabGroupLayoutNode, groupId: string): LeafPlacement | null {
  if (root.type === 'leaf') {
    return null
  }
  if (root.first.type === 'leaf' && root.first.groupId === groupId) {
    return { sibling: root.second, direction: root.direction, isFirst: true }
  }
  if (root.second.type === 'leaf' && root.second.groupId === groupId) {
    return { sibling: root.first, direction: root.direction, isFirst: false }
  }
  return findLeafPlacement(root.first, groupId) ?? findLeafPlacement(root.second, groupId)
}

export function findSiblingGroupId(root: TabGroupLayoutNode, targetGroupId: string): string | null {
  const placement = findLeafPlacement(root, targetGroupId)
  return placement ? findFirstLeaf(placement.sibling) : null
}

/** The group to focus once `closedGroupId` closes: the sibling leaf touching the freed edge, as panes do. */
export function findClosedGroupSuccessorId(
  root: TabGroupLayoutNode,
  closedGroupId: string
): string | null {
  const placement = findLeafPlacement(root, closedGroupId)
  if (!placement) {
    return null
  }
  let node = placement.sibling
  while (node.type === 'split') {
    // Why: an orthogonal split touches the closed edge with every child; reading order breaks the tie.
    node = node.direction === placement.direction && !placement.isFirst ? node.second : node.first
  }
  return node.groupId
}

export function removeGroupLayoutLeaf(
  root: TabGroupLayoutNode,
  targetGroupId: string
): TabGroupLayoutNode | null {
  if (root.type === 'leaf') {
    return root.groupId === targetGroupId ? null : root
  }
  if (root.first.type === 'leaf' && root.first.groupId === targetGroupId) {
    return root.second
  }
  if (root.second.type === 'leaf' && root.second.groupId === targetGroupId) {
    return root.first
  }
  const first = removeGroupLayoutLeaf(root.first, targetGroupId)
  const second = removeGroupLayoutLeaf(root.second, targetGroupId)
  if (first === null) {
    return second
  }
  if (second === null) {
    return first
  }
  return { ...root, first, second }
}

/** Builds a record from `previous` with one entry set, or deleted for null; the renderer passes its seam helper. */
export type ReplaceRecordEntries = <V>(
  previous: Readonly<Record<string, V>>,
  replacements: Iterable<readonly [key: string, value: V | null]>
) => Record<string, V>

export function collapseGroupLayout(
  layoutByWorktree: Record<string, TabGroupLayoutNode>,
  activeGroupIdByWorktree: Record<string, string>,
  worktreeId: string,
  groupId: string,
  fallbackGroupId: string | null | undefined,
  replaceEntries: ReplaceRecordEntries,
  floatingGroupId?: string | null
): {
  layoutByWorktree: Record<string, TabGroupLayoutNode>
  activeGroupIdByWorktree: Record<string, string>
} {
  const currentLayout = layoutByWorktree[worktreeId]
  if (!currentLayout) {
    return { layoutByWorktree, activeGroupIdByWorktree }
  }
  const collapsed = collapseWorktreeGroupLayout(
    currentLayout,
    activeGroupIdByWorktree[worktreeId],
    groupId,
    fallbackGroupId,
    floatingGroupId
  )
  return {
    layoutByWorktree: replaceEntries(layoutByWorktree, [[worktreeId, collapsed.layout]]),
    activeGroupIdByWorktree: replaceEntries(activeGroupIdByWorktree, [
      [worktreeId, collapsed.activeGroupId]
    ])
  }
}

/** collapseGroupLayout's values for its one worktree: a null layout deletes the entry; an active group other than the closed one keeps focus, and the floating group never takes it. */
export function collapseWorktreeGroupLayout<A extends string | undefined>(
  currentLayout: TabGroupLayoutNode,
  currentActiveGroupId: A,
  groupId: string,
  fallbackGroupId?: string | null,
  floatingGroupId?: string | null
): { layout: TabGroupLayoutNode | null; activeGroupId: string | A } {
  return {
    layout: removeGroupLayoutLeaf(currentLayout, groupId),
    activeGroupId:
      currentActiveGroupId === undefined || currentActiveGroupId === groupId
        ? ([findClosedGroupSuccessorId(currentLayout, groupId), fallbackGroupId].find(
            (candidate): candidate is string => candidate != null && candidate !== floatingGroupId
          ) ?? currentActiveGroupId)
        : currentActiveGroupId
  }
}

/** Moves an existing group's leaf to `side` of another group; the moved group keeps its id. */
export function moveGroupLeafBeside(
  root: TabGroupLayoutNode,
  groupId: string,
  besideGroupId: string,
  side: 'left' | 'right' | 'up' | 'down'
): TabGroupLayoutNode {
  const rest = removeGroupLayoutLeaf(root, groupId) ?? { type: 'leaf', groupId: besideGroupId }
  const direction = side === 'left' || side === 'right' ? 'horizontal' : 'vertical'
  const position = side === 'left' || side === 'up' ? 'first' : 'second'
  return replaceLeaf(
    rest,
    besideGroupId,
    buildSplitNode(besideGroupId, groupId, direction, position)
  )
}

export function holdsGroup(node: TabGroupLayoutNode, groupId: string): boolean {
  return node.type === 'leaf'
    ? node.groupId === groupId
    : holdsGroup(node.first, groupId) || holdsGroup(node.second, groupId)
}

/** Move beside the smallest branch containing both groups (or the single matching group); null if none contains both. */
export function moveGroupLeafBesideBranch(
  root: TabGroupLayoutNode,
  groupId: string,
  fromGroupId: string,
  toGroupId: string,
  side: 'left' | 'right' | 'up' | 'down',
  ratio = 0.5
): TabGroupLayoutNode | null {
  const leaf: TabGroupLayoutNode = { type: 'leaf', groupId }
  const direction = side === 'left' || side === 'right' ? 'horizontal' : 'vertical'
  const leafFirst = side === 'left' || side === 'up'
  const besideBranch = (node: TabGroupLayoutNode): TabGroupLayoutNode | null => {
    if (!holdsGroup(node, fromGroupId) || !holdsGroup(node, toGroupId)) {
      return null
    }
    if (node.type === 'split') {
      const first = besideBranch(node.first)
      if (first) {
        return { ...node, first }
      }
      const second = besideBranch(node.second)
      if (second) {
        return { ...node, second }
      }
    }
    return {
      type: 'split',
      direction,
      first: leafFirst ? leaf : node,
      second: leafFirst ? node : leaf,
      ratio
    }
  }
  const rest = removeGroupLayoutLeaf(root, groupId)
  return rest && besideBranch(rest)
}

/** `collapseWorktreeGroupLayout` among `groups`, which still hold the removed one: a fallback
 *  naming the floating group falls to the first main group left. */
export function collapseWorktreeGroupLayoutAmong<A extends string | undefined>(
  currentLayout: TabGroupLayoutNode,
  currentActiveGroupId: A,
  groupId: string,
  groups: readonly { id: string; floating?: true }[],
  fallbackGroupId?: string | null
): { layout: TabGroupLayoutNode | null; activeGroupId: string | A } {
  const floatingGroupId = floatingGroupIdOf(groups)
  const mainFallbackGroupId =
    fallbackGroupId === undefined || fallbackGroupId === floatingGroupId
      ? firstMainGroupId(groups.filter((group) => group.id !== groupId))
      : fallbackGroupId
  return collapseWorktreeGroupLayout(
    currentLayout,
    currentActiveGroupId,
    groupId,
    mainFallbackGroupId,
    floatingGroupId
  )
}
