import type { ExecutionHostId } from '../execution-host/execution-host'
import type { TabGroupSplitDirection } from '../workspace-layout/tab-groups/tab-types'

export type BotTileLeaf = { type: 'leaf'; paneId: string; botId: string; hostId: ExecutionHostId }
export type BotTileLayoutNode =
  | BotTileLeaf
  | {
      type: 'split'
      direction: TabGroupSplitDirection
      first: BotTileLayoutNode
      second: BotTileLayoutNode
      ratio: number
    }
export type BotTileWindowState = { root: BotTileLayoutNode | null; focusedPaneId: string | null }
export type BotTilePath = readonly ('first' | 'second')[]

export function botTileLeaves(root: BotTileLayoutNode | null): BotTileLeaf[] {
  if (!root) {
    return []
  }
  return root.type === 'leaf'
    ? [root]
    : [...botTileLeaves(root.first), ...botTileLeaves(root.second)]
}

export function splitBotTile(
  state: BotTileWindowState,
  paneId: string,
  leaf: BotTileLeaf,
  direction: TabGroupSplitDirection,
  before = false
): BotTileWindowState {
  const leaves = botTileLeaves(state.root)
  const existing = leaves.find((item) => item.hostId === leaf.hostId && item.botId === leaf.botId)
  if (existing) {
    return { ...state, focusedPaneId: existing.paneId }
  }
  if (
    !state.root ||
    leaves.some((item) => item.paneId === leaf.paneId) ||
    !leaves.some((item) => item.paneId === paneId)
  ) {
    return state
  }
  function replace(node: BotTileLayoutNode): BotTileLayoutNode {
    if (node.type === 'leaf') {
      return node.paneId === paneId
        ? {
            type: 'split',
            direction,
            first: before ? leaf : node,
            second: before ? node : leaf,
            ratio: 0.5
          }
        : node
    }
    return { ...node, first: replace(node.first), second: replace(node.second) }
  }
  return { root: replace(state.root), focusedPaneId: leaf.paneId }
}

export function pruneBotTiles(
  root: BotTileLayoutNode | null,
  keep: (leaf: BotTileLeaf) => boolean
): BotTileLayoutNode | null {
  if (!root) {
    return null
  }
  if (root.type === 'leaf') {
    return keep(root) ? root : null
  }
  const first = pruneBotTiles(root.first, keep)
  const second = pruneBotTiles(root.second, keep)
  return first && second ? { ...root, first, second } : (first ?? second)
}

export function removeBotTile(state: BotTileWindowState, paneId: string): BotTileWindowState {
  function remove(node: BotTileLayoutNode): {
    root: BotTileLayoutNode | null
    focus: string | null
  } {
    if (node.type === 'leaf') {
      return node.paneId === paneId ? { root: null, focus: null } : { root: node, focus: null }
    }
    const first = remove(node.first)
    const second = remove(node.second)
    if (!first.root) {
      return { root: second.root, focus: botTileLeaves(second.root)[0]?.paneId ?? null }
    }
    if (!second.root) {
      return { root: first.root, focus: botTileLeaves(first.root)[0]?.paneId ?? null }
    }
    return {
      root: { ...node, first: first.root, second: second.root },
      focus: first.focus ?? second.focus
    }
  }
  if (!state.root || !botTileLeaves(state.root).some((leaf) => leaf.paneId === paneId)) {
    return state
  }
  const result = remove(state.root)
  return {
    root: result.root,
    focusedPaneId: state.focusedPaneId === paneId ? result.focus : state.focusedPaneId
  }
}

export function setBotTileRatio(
  root: BotTileLayoutNode,
  path: BotTilePath,
  ratio: number
): BotTileLayoutNode {
  if (root.type === 'leaf' || !Number.isFinite(ratio)) {
    return root
  }
  if (path.length === 0) {
    return { ...root, ratio: Math.max(0.15, Math.min(0.85, ratio)) }
  }
  const [side, ...rest] = path
  return { ...root, [side]: setBotTileRatio(root[side], rest, ratio) }
}

export function validateBotTileState(
  state: BotTileWindowState,
  hasBot: (hostId: ExecutionHostId, botId: string) => boolean
): BotTileWindowState {
  const paneIds = new Set<string>()
  const bots = new Map<ExecutionHostId, Set<string>>()
  const root = pruneBotTiles(state.root, (leaf) => {
    const hostBots = bots.get(leaf.hostId) ?? new Set<string>()
    if (
      !leaf.paneId ||
      !leaf.botId ||
      paneIds.has(leaf.paneId) ||
      hostBots.has(leaf.botId) ||
      !hasBot(leaf.hostId, leaf.botId)
    ) {
      return false
    }
    paneIds.add(leaf.paneId)
    hostBots.add(leaf.botId)
    bots.set(leaf.hostId, hostBots)
    return true
  })
  return {
    root,
    focusedPaneId:
      state.focusedPaneId && paneIds.has(state.focusedPaneId)
        ? state.focusedPaneId
        : (botTileLeaves(root)[0]?.paneId ?? null)
  }
}

export function canSplitBotTile(
  width: number,
  height: number,
  direction: TabGroupSplitDirection,
  gutter = 0
): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    Number.isFinite(gutter) &&
    gutter >= 0 &&
    (direction === 'horizontal'
      ? width - gutter >= 640 && height >= 240
      : width >= 320 && height - gutter >= 480)
  )
}
