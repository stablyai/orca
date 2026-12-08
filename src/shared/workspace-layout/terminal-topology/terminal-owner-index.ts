// Bounded per-partition index of TerminalLeafOwner records, updated incrementally via session patch lineage.

import type { WorkspaceSessionPartitionId } from '../../workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { patchDeltaWorktreeKeysBetween } from '../persistence/workspace-layout-session-patch-lineage'
import { collectLayoutLeafIdsInOrder } from './terminal-pane-tree'
import type {
  TerminalLeafOwner,
  TerminalOwnerConflictReason,
  TerminalSessionPartition
} from './terminal-owner-invariants'

const MAX_CACHED_PARTITIONS = 16

type PartitionOwnerSlot = {
  hostId: WorkspaceSessionPartitionId
  session: WorkspaceSessionState
  tabsByWorktree: WorkspaceSessionState['tabsByWorktree']
  terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId']
  incarnations: WorkspaceSessionState['terminalPtyIncarnationsByPaneKey']
  byLeafId: Map<string, TerminalLeafOwner[]>
  byPtyId: Map<string, TerminalLeafOwner[]>
  byWorktree: Map<string, TerminalLeafOwner[]>
  worktreeByTabId: Map<string, string>
}

const cachedPartitions = /* @__PURE__ */ new Map<string, PartitionOwnerSlot>()

function addOwnerToIndex(slot: PartitionOwnerSlot, owner: TerminalLeafOwner): void {
  const byLeaf = slot.byLeafId.get(owner.leafId)
  if (byLeaf) {
    byLeaf.push(owner)
  } else {
    slot.byLeafId.set(owner.leafId, [owner])
  }
  if (owner.ptyId !== undefined) {
    const byPty = slot.byPtyId.get(owner.ptyId)
    if (byPty) {
      byPty.push(owner)
    } else {
      slot.byPtyId.set(owner.ptyId, [owner])
    }
  }
}

function removeFromBucket(
  map: Map<string, TerminalLeafOwner[]>,
  key: string,
  owner: TerminalLeafOwner
): void {
  const bucket = map.get(key)
  if (!bucket) {
    return
  }
  const idx = bucket.indexOf(owner)
  if (idx !== -1) {
    bucket.splice(idx, 1)
  }
  if (bucket.length === 0) {
    map.delete(key)
  }
}

function removeWorktreeOwners(slot: PartitionOwnerSlot, worktreeId: string): void {
  const existing = slot.byWorktree.get(worktreeId)
  if (!existing) {
    return
  }
  for (const owner of existing) {
    removeFromBucket(slot.byLeafId, owner.leafId, owner)
    if (owner.ptyId !== undefined) {
      removeFromBucket(slot.byPtyId, owner.ptyId, owner)
    }
    if (slot.worktreeByTabId.get(owner.tab.id) === worktreeId) {
      slot.worktreeByTabId.delete(owner.tab.id)
    }
  }
  slot.byWorktree.delete(worktreeId)
}

function collectWorktreeOwners(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  worktreeId: string,
  startOrder: number
): TerminalLeafOwner[] {
  const tabs = session.tabsByWorktree?.[worktreeId]
  if (!tabs || tabs.length === 0) {
    return []
  }
  const owners: TerminalLeafOwner[] = []
  let order = startOrder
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
        order: order++
      })
    }
  }
  return owners
}

function indexWorktree(
  slot: PartitionOwnerSlot,
  session: WorkspaceSessionState,
  worktreeId: string
): void {
  const owners = collectWorktreeOwners(slot.hostId, session, worktreeId, 0)
  if (owners.length === 0) {
    return
  }
  slot.byWorktree.set(worktreeId, owners)
  for (const owner of owners) {
    addOwnerToIndex(slot, owner)
    slot.worktreeByTabId.set(owner.tab.id, worktreeId)
  }
}

function buildFreshSlot(partition: TerminalSessionPartition): PartitionOwnerSlot {
  const { hostId, session } = partition
  const slot: PartitionOwnerSlot = {
    hostId,
    session,
    tabsByWorktree: session.tabsByWorktree,
    terminalLayoutsByTabId: session.terminalLayoutsByTabId,
    incarnations: session.terminalPtyIncarnationsByPaneKey,
    byLeafId: new Map(),
    byPtyId: new Map(),
    byWorktree: new Map(),
    worktreeByTabId: new Map()
  }
  let order = 0
  for (const worktreeId of Object.keys(session.tabsByWorktree ?? {})) {
    const owners = collectWorktreeOwners(hostId, session, worktreeId, order)
    order += owners.length
    if (owners.length > 0) {
      slot.byWorktree.set(worktreeId, owners)
      for (const owner of owners) {
        addOwnerToIndex(slot, owner)
        slot.worktreeByTabId.set(owner.tab.id, worktreeId)
      }
    }
  }
  return slot
}

function collectStampChangedWorktrees(
  slot: PartitionOwnerSlot,
  nextIncarnations: WorkspaceSessionState['terminalPtyIncarnationsByPaneKey'],
  deltaKeys: Set<string>
): boolean {
  const prev = slot.incarnations
  if (prev === nextIncarnations) {
    return true
  }
  const addForPaneKey = (paneKey: string): boolean => {
    const sep = paneKey.lastIndexOf(':')
    if (sep <= 0) {
      return false
    }
    const tabId = paneKey.slice(0, sep)
    const wt = slot.worktreeByTabId.get(tabId)
    if (wt !== undefined) {
      deltaKeys.add(wt)
    }
    return true
  }
  for (const [paneKey, value] of Object.entries(nextIncarnations ?? {})) {
    if (prev?.[paneKey] !== value && !addForPaneKey(paneKey)) {
      return false
    }
  }
  for (const [paneKey, value] of Object.entries(prev ?? {})) {
    if (nextIncarnations?.[paneKey] !== value && !addForPaneKey(paneKey)) {
      return false
    }
  }
  return true
}

function touchSlot(key: string, slot: PartitionOwnerSlot): PartitionOwnerSlot {
  cachedPartitions.delete(key)
  cachedPartitions.set(key, slot)
  if (cachedPartitions.size > MAX_CACHED_PARTITIONS) {
    const oldest = cachedPartitions.keys().next().value
    if (oldest !== undefined) {
      cachedPartitions.delete(oldest)
    }
  }
  return slot
}

function getPartitionOwnerSlot(partition: TerminalSessionPartition): PartitionOwnerSlot {
  const { hostId, session } = partition
  const existing = cachedPartitions.get(hostId)
  if (existing) {
    if (
      existing.session === session ||
      (existing.tabsByWorktree === session.tabsByWorktree &&
        existing.terminalLayoutsByTabId === session.terminalLayoutsByTabId &&
        existing.incarnations === session.terminalPtyIncarnationsByPaneKey)
    ) {
      existing.session = session
      return touchSlot(hostId, existing)
    }
    const deltaKeys = patchDeltaWorktreeKeysBetween(existing.session, session)
    if (
      deltaKeys !== null &&
      collectStampChangedWorktrees(existing, session.terminalPtyIncarnationsByPaneKey, deltaKeys)
    ) {
      for (const worktreeId of deltaKeys) {
        removeWorktreeOwners(existing, worktreeId)
        indexWorktree(existing, session, worktreeId)
      }
      existing.session = session
      existing.tabsByWorktree = session.tabsByWorktree
      existing.terminalLayoutsByTabId = session.terminalLayoutsByTabId
      existing.incarnations = session.terminalPtyIncarnationsByPaneKey
      return touchSlot(hostId, existing)
    }
  }
  return touchSlot(hostId, buildFreshSlot(partition))
}

/** Indexed lookup for a single partition; returns `'fallback'` when >1 candidate needs exact partition-order tie-break. */
export function findPartitionBindingConflictIndexed(
  partition: TerminalSessionPartition,
  binding: { tabId: string; leafId: string; ptyId: string; incarnationId?: string },
  hostId: WorkspaceSessionPartitionId,
  isSameTerminal: (
    left: { ptyId: string | undefined; incarnationId?: string },
    right: { ptyId: string | undefined; incarnationId?: string }
  ) => boolean
): { reason: TerminalOwnerConflictReason; owner: TerminalLeafOwner } | null | 'fallback' {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return 'fallback'
  }
  const slot = getPartitionOwnerSlot(partition)
  const byLeaf = slot.byLeafId.get(binding.leafId)
  const byPty = slot.byPtyId.get(binding.ptyId)
  if (!byLeaf && !byPty) {
    return null
  }
  let match: { reason: TerminalOwnerConflictReason; owner: TerminalLeafOwner } | null = null
  const seen = new Set<TerminalLeafOwner>()
  const inspect = (owner: TerminalLeafOwner): 'fallback' | null => {
    if (seen.has(owner)) {
      return null
    }
    seen.add(owner)
    let reason: TerminalOwnerConflictReason | null = null
    if (owner.leafId === binding.leafId) {
      if (owner.tab.id !== binding.tabId) {
        reason =
          partition.hostId === hostId ? 'leaf_in_other_tab' : 'leaf_in_other_tab_on_other_host'
      }
    } else if (isSameTerminal(owner, binding)) {
      reason = 'pty_bound_to_other_leaf'
    }
    if (reason === null) {
      return null
    }
    if (match !== null) {
      return 'fallback'
    }
    match = { reason, owner }
    return null
  }
  if (byLeaf) {
    for (const owner of byLeaf) {
      if (inspect(owner) === 'fallback') {
        return 'fallback'
      }
    }
  }
  if (byPty) {
    for (const owner of byPty) {
      if (inspect(owner) === 'fallback') {
        return 'fallback'
      }
    }
  }
  return match
}

export function clearPartitionOwnerIndexCache(): void {
  cachedPartitions.clear()
}
