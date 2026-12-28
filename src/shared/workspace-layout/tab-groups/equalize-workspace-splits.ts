import { collectTabGroupLayoutGroupIds } from './tab-group-layout-ids'
import type { TabGroupLayoutNode } from './tab-types'

type Split = Extract<TabGroupLayoutNode, { type: 'split' }>
type Divider = { node: Split; ratio: number; boundary?: string }

/** A perpendicular branch is one slot in its parent and has its own independently sized row or column. */
function visitRows(
  root: TabGroupLayoutNode,
  retained: ReadonlySet<string>,
  visit: (row: Divider[]) => void
): void {
  function walk(
    node: TabGroupLayoutNode,
    parent?: Split,
    row: Divider[] = []
  ): {
    first?: string
    weight: number
  } {
    if (node.type === 'leaf') {
      return { first: retained.has(node.groupId) ? node.groupId : undefined, weight: 1 }
    }
    const continues = node.direction === parent?.direction
    const peers = continues ? row : []
    const left = walk(node.first, node, peers)
    const right = walk(node.second, node, peers)
    const total = left.weight + right.weight
    // Among retained groups in reading order, each gap is uniquely named by the group after it.
    peers.push({
      node,
      ratio: left.weight / total,
      boundary: left.first === undefined ? undefined : right.first
    })
    if (!continues) {
      visit(peers)
    }
    return { first: left.first ?? right.first, weight: continues ? total : 1 }
  }
  walk(root)
}

/** Resize only rows and columns that gained or lost a group. Keep the new tree, order and focus. */
export function equalizeWorkspaceSplits(
  before: TabGroupLayoutNode | undefined,
  after: TabGroupLayoutNode,
  movedGroupId?: string
): TabGroupLayoutNode {
  if (before === after || !before || after.type === 'leaf') {
    return after
  }
  const retained = collectTabGroupLayoutGroupIds(before)
  const remaining = collectTabGroupLayoutGroupIds(after)
  for (const id of retained) {
    if (!remaining.has(id) || id === movedGroupId) {
      retained.delete(id)
    }
  }
  const oldSizes = new Map<string, number>()
  visitRows(before, retained, (row) => {
    for (const { boundary } of row) {
      if (boundary !== undefined) {
        oldSizes.set(boundary, row.length)
      }
    }
  })
  const changes = new Map<Split, number>()
  visitRows(after, retained, (row) => {
    if (
      row.every(({ boundary }) => boundary !== undefined && oldSizes.get(boundary) === row.length)
    ) {
      return
    }
    for (const { node, ratio } of row) {
      if ((node.ratio ?? 0.5) !== ratio) {
        changes.set(node, ratio)
      }
    }
  })

  function apply(node: TabGroupLayoutNode): TabGroupLayoutNode {
    if (node.type === 'leaf') {
      return node
    }
    const first = apply(node.first)
    const second = apply(node.second)
    const ratio = changes.get(node)
    return first === node.first && second === node.second && ratio === undefined
      ? node
      : { ...node, first, second, ...(ratio !== undefined ? { ratio } : {}) }
  }
  return changes.size ? apply(after) : after
}
