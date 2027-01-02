import { SPLIT_RATIO_TOLERANCE } from '../terminal-topology/terminal-pane-tree'
import type { TabGroupLayoutNode } from './tab-types'

type Split = Extract<TabGroupLayoutNode, { type: 'split' }>
/** Same-axis neighbors share one row or column; a perpendicular split fills one slot of it. */
type Run = { direction: Split['direction']; slots: ReadonlySet<string>[] }

function groupIdsIn(node: TabGroupLayoutNode, ids = new Set<string>()): Set<string> {
  if (node.type === 'leaf') {
    return ids.add(node.groupId)
  }
  groupIdsIn(node.first, ids)
  return groupIdsIn(node.second, ids)
}

function slotNodes(node: TabGroupLayoutNode, direction: Split['direction']): TabGroupLayoutNode[] {
  return node.type === 'split' && node.direction === direction
    ? [...slotNodes(node.first, direction), ...slotNodes(node.second, direction)]
    : [node]
}

function runAt(split: Split): Run {
  return {
    direction: split.direction,
    slots: slotNodes(split, split.direction).map((slot) => groupIdsIn(slot))
  }
}

function runsIn(node: TabGroupLayoutNode): Run[] {
  return node.type === 'leaf'
    ? []
    : [runAt(node), ...slotNodes(node, node.direction).flatMap((slot) => runsIn(slot))]
}

const sameRun = (left: Run, right: Run): boolean =>
  left.direction === right.direction &&
  left.slots.length === right.slots.length &&
  left.slots.every((slot, index) => [...slot].some((id) => right.slots[index].has(id)))

/** The share that gives each slot of the split's row or column the same size. */
export function evenSplitRatio(split: Split): number {
  const first = slotNodes(split.first, split.direction).length
  const second = slotNodes(split.second, split.direction).length
  return Math.round((first / (first + second)) * 1000) / 1000
}

export function isEvenSplit(split: Split): boolean {
  return Math.abs((split.ratio ?? 0.5) - evenSplitRatio(split)) <= SPLIT_RATIO_TOLERANCE
}

/** A ratio dragged onto the even one, moved just past it so a client hiding groups keeps the drag. */
export function draggedSplitRatio(split: Split, ratio: number): number {
  if (!isEvenSplit({ ...split, ratio })) {
    return ratio
  }
  const even = evenSplitRatio(split)
  const step = SPLIT_RATIO_TOLERANCE + 0.001
  return ratio < even ? even - step : even + step
}

/** Gives equal shares in each row or column that gained, lost or reordered groups; others keep their sizes. */
export function balanceChangedGroupRuns<T extends TabGroupLayoutNode | null | undefined>(
  before: TabGroupLayoutNode | null | undefined,
  after: T
): T | TabGroupLayoutNode {
  if (!before || !after || before === after) {
    return after
  }
  const previous = runsIn(before)
  const balance = (
    node: TabGroupLayoutNode,
    parent?: Run,
    parentEven = false
  ): TabGroupLayoutNode => {
    if (node.type === 'leaf') {
      return node
    }
    const run = parent?.direction === node.direction ? parent : runAt(node)
    const even = run === parent ? parentEven : !previous.some((entry) => sameRun(entry, run))
    const first = balance(node.first, run, even)
    const second = balance(node.second, run, even)
    const ratio = even ? evenSplitRatio(node) : node.ratio
    return first === node.first && second === node.second && ratio === node.ratio
      ? node
      : { ...node, first, second, ratio }
  }
  return balance(after)
}
