import { parseExecutionHostId } from '../../execution-host/execution-host'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../workspace-session/teammate-homes-session-partition'
import { parseAppSshPtyId } from '../../remote-runtime/ssh/ssh-pty-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { isTerminalLeafId } from '../stable-pane-id'
import type { TerminalPaneLayoutNode, TerminalTab } from '../terminal-tab-types'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { collectLayoutLeafIdsInOrder } from './terminal-pane-tree'

// Require one leaf per terminal and one tab per leaf ID; binding writes report breaches without removing them.

export type TerminalSessionPartition = {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
}

export type TerminalLeafOwner = {
  hostId: WorkspaceSessionPartitionId
  worktreeId: string
  tab: TerminalTab
  leafId: string
  ptyId: string | undefined
  incarnationId: string | undefined
  /** Tree order across the partition, for deterministic tie-breaks. */
  order: number
}

export type TerminalOwnerConflictReason =
  | 'pty_bound_to_other_leaf'
  | 'leaf_in_other_tab'
  // Kept apart: older relay reattaches left SSH panes in `local`, so this may be one moved surface.
  | 'leaf_in_other_tab_on_other_host'

/** `runtime:` partitions belong to a remote Orca server and are written only by its tab sync. */
export function isTerminalOwnerPartition(hostId: WorkspaceSessionPartitionId): boolean {
  const kind = parseExecutionHostId(executionHostOfPartition(hostId))?.kind
  return kind === 'local' || kind === 'ssh'
}

/** Every leaf of every tab row; a layout left behind by a removed tab row owns nothing. */
export function collectTerminalLeafOwners({
  hostId,
  session
}: TerminalSessionPartition): TerminalLeafOwner[] {
  const owners: TerminalLeafOwner[] = []
  for (const [worktreeId, tabs] of Object.entries(session.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      const layout = session.terminalLayoutsByTabId?.[tab.id]
      for (const leafId of collectLayoutLeafIdsInOrder(layout?.root)) {
        owners.push({
          hostId,
          worktreeId,
          tab,
          leafId,
          ptyId: layout?.ptyIdsByLeafId?.[leafId],
          incarnationId: session.terminalPtyIncarnationsByPaneKey?.[`${tab.id}:${leafId}`],
          order: owners.length
        })
      }
    }
  }
  return owners
}

/** Relay ids like `pty-1` repeat across relay restarts, so without an incarnation they prove nothing. */
export function isRepeatingRelayPtyId(ptyId: string): boolean {
  const relayPtyId = parseAppSshPtyId(ptyId)?.relayPtyId
  return relayPtyId !== undefined && /^pty-\d+$/.test(relayPtyId)
}

/** Incarnations identify terminals; missing incarnation may fall back to PTY ID only when that ID does not repeat across relay restarts. */
export function isSameTerminal(
  left: { ptyId: string | undefined; incarnationId?: string },
  right: { ptyId: string | undefined; incarnationId?: string }
): boolean {
  if (left.ptyId === undefined || left.ptyId !== right.ptyId) {
    return false
  }
  if (left.incarnationId !== undefined && right.incarnationId !== undefined) {
    return left.incarnationId === right.incarnationId
  }
  return !isRepeatingRelayPtyId(left.ptyId)
}

type PartitionOwnerFastIndex = {
  /** Leaf ID -> owning tabId, or null when multiple tabs in the partition reference the same leafId. */
  leafTabId: Map<string, string | null>
  ptyIds: Set<string>
}

// Weakly keyed by (tabsByWorktree, terminalLayoutsByTabId) so untouched remote partitions resolve in O(1).
const partitionOwnerIndexCache = new WeakMap<
  object,
  WeakMap<object, PartitionOwnerFastIndex | 'seen'>
>()

function walkNodeForConflict(
  node: TerminalPaneLayoutNode | null | undefined,
  ptyIdsByLeafId: Record<string, string> | undefined,
  tabId: string,
  binding: { tabId: string; leafId: string; ptyId: string }
): boolean {
  if (!node) {
    return false
  }
  if (node.type === 'leaf') {
    const leafId = node.leafId
    if (leafId === binding.leafId) {
      return tabId !== binding.tabId
    }
    return ptyIdsByLeafId !== undefined && ptyIdsByLeafId[leafId] === binding.ptyId
  }
  return (
    walkNodeForConflict(node.first, ptyIdsByLeafId, tabId, binding) ||
    walkNodeForConflict(node.second, ptyIdsByLeafId, tabId, binding)
  )
}

function indexNodeLeaves(
  node: TerminalPaneLayoutNode | null | undefined,
  ptyIdsByLeafId: Record<string, string> | undefined,
  tabId: string,
  leafTabId: Map<string, string | null>,
  ptyIds: Set<string>
): void {
  if (!node) {
    return
  }
  if (node.type === 'leaf') {
    const leafId = node.leafId
    const prev = leafTabId.get(leafId)
    if (prev === undefined) {
      leafTabId.set(leafId, tabId)
    } else if (prev !== tabId) {
      leafTabId.set(leafId, null)
    }
    const ptyId = ptyIdsByLeafId?.[leafId]
    if (ptyId !== undefined) {
      ptyIds.add(ptyId)
    }
    return
  }
  indexNodeLeaves(node.first, ptyIdsByLeafId, tabId, leafTabId, ptyIds)
  indexNodeLeaves(node.second, ptyIdsByLeafId, tabId, leafTabId, ptyIds)
}

function partitionMayHaveConflict(
  session: WorkspaceSessionState,
  binding: { tabId: string; leafId: string; ptyId: string }
): boolean {
  const tabsByWorktree = session.tabsByWorktree
  const layoutsByTabId = session.terminalLayoutsByTabId
  if (!tabsByWorktree || !layoutsByTabId) {
    return false
  }
  let byLayouts = partitionOwnerIndexCache.get(tabsByWorktree)
  const cached = byLayouts?.get(layoutsByTabId)
  if (cached && cached !== 'seen') {
    const ownerTab = cached.leafTabId.get(binding.leafId)
    if (ownerTab !== undefined && ownerTab !== binding.tabId) {
      return true
    }
    return cached.ptyIds.has(binding.ptyId)
  }
  if (cached === 'seen') {
    // Build the O(1) index on the 2nd lookup of an unchanged partition (e.g. untouched remote hosts).
    const leafTabId = new Map<string, string | null>()
    const ptyIds = new Set<string>()
    for (const tabs of Object.values(tabsByWorktree)) {
      for (const tab of tabs) {
        const layout = layoutsByTabId[tab.id]
        if (layout?.root) {
          indexNodeLeaves(layout.root, layout.ptyIdsByLeafId, tab.id, leafTabId, ptyIds)
        }
      }
    }
    const built: PartitionOwnerFastIndex = { leafTabId, ptyIds }
    byLayouts!.set(layoutsByTabId, built)
    const ownerTab = leafTabId.get(binding.leafId)
    if (ownerTab !== undefined && ownerTab !== binding.tabId) {
      return true
    }
    return ptyIds.has(binding.ptyId)
  }
  if (!byLayouts) {
    byLayouts = new WeakMap()
    partitionOwnerIndexCache.set(tabsByWorktree, byLayouts)
  }
  byLayouts.set(layoutsByTabId, 'seen')
  for (const tabs of Object.values(tabsByWorktree)) {
    for (const tab of tabs) {
      const layout = layoutsByTabId[tab.id]
      if (
        layout?.root &&
        walkNodeForConflict(layout.root, layout.ptyIdsByLeafId, tab.id, binding)
      ) {
        return true
      }
    }
  }
  return false
}

/** Find duplicate saved ownership; the same tab:leaf across partitions is one surface because older SSH reattaches left local copies. */
export function findTerminalBindingConflict(
  binding: { tabId: string; leafId: string; ptyId: string; incarnationId?: string },
  hostId: WorkspaceSessionPartitionId,
  partitions: readonly TerminalSessionPartition[]
): { reason: TerminalOwnerConflictReason; owner: TerminalLeafOwner } | null {
  // Legacy leaf ids are never written into leaf-keyed layout state, so they cannot own a terminal.
  if (!isTerminalLeafId(binding.leafId)) {
    return null
  }
  for (const partition of partitions) {
    if (!isTerminalOwnerPartition(partition.hostId)) {
      continue
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN && !partitionMayHaveConflict(partition.session, binding)) {
      continue
    }
    for (const owner of collectTerminalLeafOwners(partition)) {
      if (owner.leafId === binding.leafId) {
        if (owner.tab.id !== binding.tabId) {
          const reason =
            partition.hostId === hostId ? 'leaf_in_other_tab' : 'leaf_in_other_tab_on_other_host'
          return { reason, owner }
        }
      } else if (isSameTerminal(owner, binding)) {
        return { reason: 'pty_bound_to_other_leaf', owner }
      }
    }
  }
  return null
}
