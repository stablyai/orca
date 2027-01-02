import { isTerminalLeafId } from '../stable-pane-id'
import type {
  TerminalLayoutSnapshot,
  TerminalPaneLayoutNode,
  TerminalPaneSplitDirection
} from '../terminal-tab-types'

/** The pane a rootless layout names: its active leaf, else its only bound leaf. */
export function resolveRootlessTerminalLayoutLeafId(
  snapshot: Pick<TerminalLayoutSnapshot, 'activeLeafId' | 'ptyIdsByLeafId'>
): string | null {
  if (snapshot.activeLeafId && isTerminalLeafId(snapshot.activeLeafId)) {
    return snapshot.activeLeafId
  }
  const boundLeafIds = Object.keys(snapshot.ptyIdsByLeafId ?? {}).filter(isTerminalLeafId)
  return boundLeafIds.length === 1 ? boundLeafIds[0] : null
}

export function collectLayoutLeafIdsInOrder(
  node: TerminalPaneLayoutNode | null | undefined
): string[] {
  const leaves: string[] = []
  function collect(current: TerminalPaneLayoutNode | null | undefined): void {
    if (!current) {
      return
    }
    if (current.type === 'leaf') {
      leaves.push(current.leafId)
    } else {
      collect(current.first)
      collect(current.second)
    }
  }
  collect(node)
  return leaves
}

/** A tab's panes: its tree's leaves, then panes bound to a terminal the tree lacks (saved by older adoptions). */
export function collectTerminalLayoutPaneLeafIds(
  layout: Pick<TerminalLayoutSnapshot, 'root' | 'ptyIdsByLeafId'> | null | undefined
): string[] {
  // Why: a rootless layout names no panes until restore repairs it; its bindings alone prove none.
  if (!layout?.root) {
    return []
  }
  const leafIds = collectLayoutLeafIdsInOrder(layout.root)
  const inTree = new Set(leafIds)
  for (const [leafId, ptyId] of Object.entries(layout.ptyIdsByLeafId ?? {})) {
    if (ptyId && !inTree.has(leafId) && isTerminalLeafId(leafId)) {
      leafIds.push(leafId)
    }
  }
  return leafIds
}

/** Places a pane the tree lacks; the tree is unchanged when it already holds the pane. */
export function ensureLayoutLeaf(
  root: TerminalPaneLayoutNode | null | undefined,
  leafId: string
): TerminalPaneLayoutNode {
  const leaf: TerminalPaneLayoutNode = { type: 'leaf', leafId }
  if (!root) {
    return leaf
  }
  return layoutContainsLeafId(root, leafId)
    ? root
    : { type: 'split', direction: 'vertical', first: root, second: leaf }
}

export function firstLayoutLeafId(node: TerminalPaneLayoutNode | null): string | null {
  if (!node) {
    return null
  }
  return node.type === 'leaf' ? node.leafId : firstLayoutLeafId(node.first)
}

export function layoutContainsLeafId(node: TerminalPaneLayoutNode | null, leafId: string): boolean {
  if (!node) {
    return false
  }
  if (node.type === 'leaf') {
    return node.leafId === leafId
  }
  return layoutContainsLeafId(node.first, leafId) || layoutContainsLeafId(node.second, leafId)
}

export function removeLayoutLeaf(
  node: TerminalPaneLayoutNode | null,
  leafId: string,
  equalize = false
): TerminalPaneLayoutNode | null {
  return removeLayoutLeaves(node, new Set([leafId]), equalize)
}

export function removeLayoutLeaves(
  node: TerminalPaneLayoutNode | null,
  leafIds: ReadonlySet<string>,
  equalize = false
): TerminalPaneLayoutNode | null {
  const affected = equalize
    ? { vertical: new Set<TerminalPaneLayoutNode>(), horizontal: new Set<TerminalPaneLayoutNode>() }
    : null

  // A collapsed divider can join two runs. Balance only once their surviving boundary is known.
  function finish(
    current: TerminalPaneLayoutNode,
    parent?: TerminalPaneSplitDirection
  ): TerminalPaneLayoutNode {
    return current.type === 'split' &&
      current.direction !== parent &&
      affected?.[current.direction].has(current)
      ? equalizeLayout(current, current.direction)
      : current
  }

  function remove(current: TerminalPaneLayoutNode): TerminalPaneLayoutNode | null {
    if (current.type === 'leaf') {
      return leafIds.has(current.leafId) ? null : current
    }
    const first = remove(current.first)
    const second = remove(current.second)
    if (first === current.first && second === current.second) {
      return current
    }
    const changed = affected?.[current.direction]
    if (!first || !second) {
      const survivor = first ?? second
      if (survivor) {
        changed?.add(survivor)
      }
      return survivor
    }
    const next = {
      ...current,
      first: finish(first, current.direction),
      second: finish(second, current.direction)
    }
    if (
      changed &&
      (changed.has(first) ||
        changed.has(second) ||
        (current.first.type === 'split' &&
          current.first.direction !== current.direction &&
          first.type === 'split' &&
          first.direction === current.direction) ||
        (current.second.type === 'split' &&
          current.second.direction !== current.direction &&
          second.type === 'split' &&
          second.direction === current.direction))
    ) {
      changed.add(next)
    }
    return next
  }

  const remaining = node && remove(node)
  return remaining && finish(remaining)
}

export type PaneSide = 'left' | 'right' | 'top' | 'bottom'

export function insertLeafBeside(
  node: TerminalPaneLayoutNode,
  targetLeafId: string,
  newLeafId: string,
  side: PaneSide,
  size?: number | 'equalize'
): TerminalPaneLayoutNode {
  const direction = side === 'left' || side === 'right' ? 'vertical' : 'horizontal'
  const before = side === 'left' || side === 'top'
  let equalizeAt: TerminalPaneLayoutNode | undefined

  function insert(current: TerminalPaneLayoutNode, runRoot = current): TerminalPaneLayoutNode {
    if (current.type === 'leaf') {
      if (current.leafId !== targetLeafId) {
        return current
      }
      if (size === 'equalize') {
        equalizeAt = runRoot
      }
      const added: TerminalPaneLayoutNode = { type: 'leaf', leafId: newLeafId }
      return {
        type: 'split',
        direction,
        first: before ? added : current,
        second: before ? current : added,
        ...(typeof size === 'number' ? { ratio: size } : {})
      }
    }
    // A perpendicular divider starts a separate row or column on each side.
    const nextRun = current.direction === direction ? runRoot : undefined
    const first = insert(current.first, nextRun)
    const second = first === current.first ? insert(current.second, nextRun) : current.second
    if (first === current.first && second === current.second) {
      return current
    }
    const split = { ...current, first, second }
    return current === equalizeAt ? equalizeLayout(split, direction) : split
  }

  return insert(node)
}

/** A pane moved within its own row or column changes places only: every pane there keeps its size. */
export function moveLeafBeside(
  root: TerminalPaneLayoutNode,
  leafId: string,
  targetLeafId: string,
  side: PaneSide
): TerminalPaneLayoutNode {
  const direction = side === 'left' || side === 'right' ? 'vertical' : 'horizontal'
  const moved = insertLeafBeside(removeLayoutLeaf(root, leafId)!, targetLeafId, leafId, side)
  const slotOf = (node: TerminalPaneLayoutNode) => (node.type === 'leaf' ? node.leafId : node)
  type SlotSizes = Map<ReturnType<typeof slotOf>, number>
  let sizes: SlotSizes = new Map()

  function measure(node: TerminalPaneLayoutNode, size: number, run: SlotSizes): void {
    if (node.type === 'split' && node.direction === direction) {
      const ratio = node.ratio && node.ratio > 0 && node.ratio < 1 ? node.ratio : 0.5
      measure(node.first, size * ratio, run)
      measure(node.second, size * (1 - ratio), run)
      return
    }
    run.set(slotOf(node), size)
    if (node.type === 'split') {
      measure(node.first, 1, new Map())
      measure(node.second, 1, new Map())
    } else if (node.leafId === leafId) {
      sizes = run
    }
  }

  function resize(node: TerminalPaneLayoutNode): { node: TerminalPaneLayoutNode; size: number } {
    const size = sizes.get(slotOf(node))
    if (size !== undefined || node.type === 'leaf') {
      return { node, size: size ?? 0 }
    }
    const first = resize(node.first)
    const second = resize(node.second)
    const resized = { ...node, first: first.node, second: second.node }
    if (!first.size || !second.size) {
      return { node: resized, size: 0 }
    }
    const total = first.size + second.size
    // Fine enough that no pane shifts, coarse enough to drop float noise.
    const share = Math.round((first.size / total) * 1e6) / 1e6
    delete resized.ratio
    if (share !== 0.5) {
      // Readers take 0 and 1 for a missing ratio.
      resized.ratio = Math.min(0.999, Math.max(0.001, share))
    }
    return { node: resized, size: total }
  }

  measure(root, 1, new Map())
  return sizes.has(targetLeafId) ? resize(moved).node : moved
}

export function samePanesIgnoringRatios(
  left: TerminalPaneLayoutNode,
  right: TerminalPaneLayoutNode
): boolean {
  if (left.type === 'leaf' || right.type === 'leaf') {
    return (
      left.type === right.type &&
      left.type === 'leaf' &&
      right.type === 'leaf' &&
      left.leafId === right.leafId
    )
  }
  return (
    left.direction === right.direction &&
    samePanesIgnoringRatios(left.first, right.first) &&
    samePanesIgnoringRatios(left.second, right.second)
  )
}

/** A ratio this close to an even split is saved as none, as the desktop window saves it. */
export const SPLIT_RATIO_TOLERANCE = 0.005

/** Same-axis panes get equal shares, so three side by side become thirds, as the window does. */
export function equalizeLayout(
  node: TerminalPaneLayoutNode,
  onlyDirection?: TerminalPaneSplitDirection
): TerminalPaneLayoutNode {
  function balance(
    current: TerminalPaneLayoutNode,
    parentDirection?: TerminalPaneSplitDirection
  ): { node: TerminalPaneLayoutNode; weight: number } {
    if (current.type === 'leaf' || (onlyDirection && current.direction !== onlyDirection)) {
      return { node: current, weight: 1 }
    }
    const first = balance(current.first, current.direction)
    const second = balance(current.second, current.direction)
    const total = first.weight + second.weight
    const share = first.weight / total
    const ratio =
      Math.abs(share - 0.5) > SPLIT_RATIO_TOLERANCE ? Math.round(share * 1000) / 1000 : undefined
    // A perpendicular group occupies one slot in its parent.
    const weight = current.direction === parentDirection ? total : 1
    if (current.ratio === ratio && current.first === first.node && current.second === second.node) {
      return { node: current, weight }
    }
    return {
      node: {
        type: 'split',
        direction: current.direction,
        ...(ratio === undefined ? {} : { ratio }),
        first: first.node,
        second: second.node
      },
      weight
    }
  }
  return balance(node).node
}
