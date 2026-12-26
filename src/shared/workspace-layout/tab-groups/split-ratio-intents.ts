// Send divider path/ratio with split identity so main changes only the intended split in its own tree; a mismatching path must refuse.

import type { TabGroupLayoutNode } from './tab-types'
import type { TerminalPaneLayoutNode } from '../terminal-tab-types'
import { equalizeWeight, SPLIT_RATIO_TOLERANCE } from '../terminal-topology/terminal-pane-tree'
import type { BrowserTabVisibility } from '../../browser/client-hosting/browser-tab-visibility'

/** A split by its direction and the first pane (or group) on each side. */
export type SplitIdentity = { direction: string; first: string; second: string }

export type SplitRatioIntent = {
  path: string
  ratio: number
  split?: SplitIdentity
  /** Visible anchors before projection; they must still belong to their original sides. */
  drawn?: Pick<SplitIdentity, 'first' | 'second'> & { browserView?: BrowserTabVisibility }
}

type SplitTree =
  | { type: 'leaf'; leafId?: string; groupId?: string }
  | { type: 'split'; direction: string; first: SplitTree; second: SplitTree; ratio?: number }

const segmentsOf = (path: string): string[] => (path.length > 0 ? path.split('.') : [])
const childPath = (path: string, segment: 'first' | 'second'): string =>
  path.length > 0 ? `${path}.${segment}` : segment

function leadingId(node: SplitTree): string {
  return node.type === 'leaf' ? (node.leafId ?? node.groupId ?? '') : leadingId(node.first)
}

function identityOf(split: Extract<SplitTree, { type: 'split' }>): SplitIdentity {
  return {
    direction: split.direction,
    first: leadingId(split.first),
    second: leadingId(split.second)
  }
}

function containsId(node: SplitTree, id: string): boolean {
  return node.type === 'leaf'
    ? leadingId(node) === id
    : containsId(node.first, id) || containsId(node.second, id)
}

/** An older window's intent names no split; it is taken at its path. */
function isSplitMeant(
  node: Extract<SplitTree, { type: 'split' }>,
  meant?: SplitIdentity,
  drawn?: SplitRatioIntent['drawn']
): boolean {
  if (meant) {
    const actual = identityOf(node)
    if (
      actual.direction !== meant.direction ||
      actual.first !== meant.first ||
      actual.second !== meant.second
    ) {
      return false
    }
  }
  return !drawn || (containsId(node.first, drawn.first) && containsId(node.second, drawn.second))
}

/** Compare ratios of trees with the same shape. */
export function changedSplitRatios(
  before: SplitTree,
  after: SplitTree,
  path = ''
): SplitRatioIntent[] {
  if (before.type !== 'split' || after.type !== 'split') {
    return []
  }
  const ratio = after.ratio ?? 0.5
  return [
    ...((before.ratio ?? 0.5) !== ratio ? [{ path, ratio, split: identityOf(after) }] : []),
    ...changedSplitRatios(before.first, after.first, childPath(path, 'first')),
    ...changedSplitRatios(before.second, after.second, childPath(path, 'second'))
  ]
}

export function allSplitRatios(root: SplitTree, path = ''): SplitRatioIntent[] {
  if (root.type !== 'split') {
    return []
  }
  return [
    { path, ratio: root.ratio ?? 0.5, split: identityOf(root) },
    ...allSplitRatios(root.first, childPath(path, 'first')),
    ...allSplitRatios(root.second, childPath(path, 'second'))
  ]
}

function equalRunRatios(node: SplitTree, direction: string, path: string): SplitRatioIntent[] {
  if (node.type !== 'split' || node.direction !== direction) {
    return []
  }
  const first = equalizeWeight(node.first, direction)
  const ratio = first / (first + equalizeWeight(node.second, direction))
  return [
    ...((node.ratio ?? 0.5) !== ratio ? [{ path, ratio, split: identityOf(node) }] : []),
    ...equalRunRatios(node.first, direction, childPath(path, 'first')),
    ...equalRunRatios(node.second, direction, childPath(path, 'second'))
  ]
}

/** Changes that even out the whole row or column holding the split at `path`; cross-axis splits keep theirs. */
export function equalizedRunRatios(root: SplitTree, path: string): SplitRatioIntent[] {
  let node = root
  let nodePath = ''
  let run = { node, path: nodePath }
  for (const segment of segmentsOf(path)) {
    if (node.type !== 'split' || (segment !== 'first' && segment !== 'second')) {
      return []
    }
    const child: SplitTree = node[segment]
    nodePath = childPath(nodePath, segment)
    if (child.type !== 'split' || child.direction !== node.direction) {
      run = { node: child, path: nodePath }
    }
    node = child
  }
  return node.type === 'split' ? equalRunRatios(run.node, node.direction, run.path) : []
}

export function splitRatioIntentAt(
  root: SplitTree,
  path: string,
  ratio: number
): SplitRatioIntent | null {
  let node: SplitTree = root
  for (const segment of segmentsOf(path)) {
    if (node.type !== 'split' || (segment !== 'first' && segment !== 'second')) {
      return null
    }
    node = node[segment]
  }
  return node.type === 'split' ? { path, ratio, split: identityOf(node) } : null
}

/** A ratio this close to even is saved as none, as the window saves it. */
const savedRatio = (ratio: number): { ratio?: number } =>
  Math.abs(ratio - 0.5) > SPLIT_RATIO_TOLERANCE ? { ratio } : {}

function withPaneRatio(
  node: TerminalPaneLayoutNode,
  segments: readonly string[],
  intent: SplitRatioIntent
): TerminalPaneLayoutNode | null {
  if (node.type !== 'split') {
    return null
  }
  const [segment, ...rest] = segments
  if (segment === undefined) {
    if (!isSplitMeant(node, intent.split, intent.drawn)) {
      return null
    }
    const { ratio: _previous, ...split } = node
    return { ...split, ...savedRatio(intent.ratio) }
  }
  if (segment !== 'first' && segment !== 'second') {
    return null
  }
  const child = withPaneRatio(node[segment], rest, intent)
  return child && (segment === 'first' ? { ...node, first: child } : { ...node, second: child })
}

function withGroupRatio(
  node: TabGroupLayoutNode,
  segments: readonly string[],
  intent: SplitRatioIntent
): TabGroupLayoutNode | null {
  if (node.type !== 'split') {
    return null
  }
  const [segment, ...rest] = segments
  if (segment === undefined) {
    return isSplitMeant(node, intent.split, intent.drawn) ? { ...node, ratio: intent.ratio } : null
  }
  if (segment !== 'first' && segment !== 'second') {
    return null
  }
  const child = withGroupRatio(node[segment], rest, intent)
  return child && (segment === 'first' ? { ...node, first: child } : { ...node, second: child })
}

/** Apply only when every path resolves to its intended split; null on any mismatch. */
export function withPaneSplitRatios(
  root: TerminalPaneLayoutNode,
  ratios: readonly SplitRatioIntent[]
): TerminalPaneLayoutNode | null {
  let next: TerminalPaneLayoutNode | null = root
  for (const intent of ratios) {
    next = next && withPaneRatio(next, segmentsOf(intent.path), intent)
  }
  return next
}

/** As `withPaneSplitRatios`, for a workspace's group splits, whose ratios are saved as set. */
export function withGroupSplitRatios(
  root: TabGroupLayoutNode,
  ratios: readonly SplitRatioIntent[]
): TabGroupLayoutNode | null {
  let next: TabGroupLayoutNode | null = root
  for (const intent of ratios) {
    next = next && withGroupRatio(next, segmentsOf(intent.path), intent)
  }
  return next
}
