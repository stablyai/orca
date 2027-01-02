// Bounded per-partition ReverseIndexedMap of workspace share refs, updated incrementally across scoped writes.

import { ReverseIndexedMap } from '../../collections/reverse-indexed-map'
import type { WorkspaceSessionPartitionId } from '../../workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { recordLayoutFallback } from '../layout-fallback-counters'
import { workspaceKeys } from './workspace-layout-load'
import { workspaceMembership } from './workspace-layout-load-slice'
import {
  noteSlicedSessionPatch,
  patchDeltaKeysBetween
} from './workspace-layout-session-patch-lineage'

export { noteSlicedSessionPatch }

export type SessionRefsIndex = ReverseIndexedMap<string, ReadonlySet<string>, string>

type WorkspaceRefsOf = (session: WorkspaceSessionState, key: string) => Set<string> | null

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
export const MAX_SLICED_WORKSPACES = 64

/** Enough hot partition slots for multi-host fleets (local + SSH + runtime + teammate homes) without unbounded growth. */
export const MAX_CACHED_SESSION_SLOTS = 16

type SessionRefsSlot = {
  session: WorkspaceSessionState
  keys: string[] | null
  refs: SessionRefsIndex
  membership: Map<string, number>
}

/** LRU-ordered slots keyed by partition id (oldest first, newest last; bounded by MAX_CACHED_SESSION_SLOTS). */
const cachedSlots = /* @__PURE__ */ new Map<string, SessionRefsSlot>()
/** Partitions previously cached and evicted by LRU; re-reading them counts as a fallback scan, unlike cold first-time init. */
const evictedSlotKeys = /* @__PURE__ */ new Set<string>()
const MAX_TRACKED_EVICTED_SLOTS = MAX_CACHED_SESSION_SLOTS * 16

function sameWorkspaceMaps(left: WorkspaceSessionState, right: WorkspaceSessionState): boolean {
  return (
    left.tabsByWorktree === right.tabsByWorktree &&
    left.unifiedTabs === right.unifiedTabs &&
    left.tabGroups === right.tabGroups &&
    left.tabGroupLayouts === right.tabGroupLayouts &&
    left.openFilesByWorktree === right.openFilesByWorktree &&
    left.browserTabsByWorktree === right.browserTabsByWorktree
  )
}

function sameWorkspaceInputs(
  previous: WorkspaceSessionState,
  current: WorkspaceSessionState,
  key: string,
  sameLayoutsMap: boolean
): boolean {
  const rows = current.tabsByWorktree?.[key]
  if (
    rows !== previous.tabsByWorktree?.[key] ||
    current.unifiedTabs?.[key] !== previous.unifiedTabs?.[key] ||
    current.tabGroups?.[key] !== previous.tabGroups?.[key] ||
    current.openFilesByWorktree?.[key] !== previous.openFilesByWorktree?.[key] ||
    current.browserTabsByWorktree?.[key] !== previous.browserTabsByWorktree?.[key]
  ) {
    return false
  }
  if (sameLayoutsMap || !rows) {
    return true
  }
  const prevLayouts = previous.terminalLayoutsByTabId
  const nextLayouts = current.terminalLayoutsByTabId
  for (const row of rows) {
    if (nextLayouts?.[row.id] !== prevLayouts?.[row.id]) {
      return false
    }
  }
  return true
}

export function buildFreshSessionRefs(
  session: WorkspaceSessionState,
  keys: readonly string[],
  refsOf: (session: WorkspaceSessionState, key: string) => Set<string> | null
): SessionRefsIndex | null {
  const refs: SessionRefsIndex = new ReverseIndexedMap((value) => value)
  for (const key of keys) {
    const held = refsOf(session, key)
    if (!held) {
      return null
    }
    refs.set(key, held)
  }
  return refs
}

export type CachedSessionRefs = {
  refs: SessionRefsIndex
  /** Partition-ordered workspace keys, computed lazily when more than one workspace is tied. */
  keys: () => readonly string[]
}

const lazyKeys = (slot: SessionRefsSlot): (() => readonly string[]) => {
  const expected = slot.session
  return () =>
    slot.session === expected ? (slot.keys ??= workspaceKeys(expected)) : workspaceKeys(expected)
}

function touchSlot(slotKey: string, slot: SessionRefsSlot): CachedSessionRefs {
  cachedSlots.delete(slotKey)
  evictedSlotKeys.delete(slotKey)
  cachedSlots.set(slotKey, slot)
  if (cachedSlots.size > MAX_CACHED_SESSION_SLOTS) {
    const oldest = cachedSlots.keys().next().value
    if (oldest !== undefined) {
      cachedSlots.delete(oldest)
      evictedSlotKeys.delete(oldest)
      evictedSlotKeys.add(oldest)
      if (evictedSlotKeys.size > MAX_TRACKED_EVICTED_SLOTS) {
        const oldestEvicted = evictedSlotKeys.values().next().value
        if (oldestEvicted !== undefined) {
          evictedSlotKeys.delete(oldestEvicted)
        }
      }
    }
  }
  return { refs: slot.refs, keys: lazyKeys(slot) }
}

/** Drop cached refs slot(s) after a partition rollback so restored objects cannot hit stale entries. */
export function invalidateCachedSessionRefs(partitionId?: WorkspaceSessionPartitionId): void {
  if (partitionId === undefined) {
    cachedSlots.clear()
    evictedSlotKeys.clear()
  } else {
    cachedSlots.delete(partitionId)
    evictedSlotKeys.delete(partitionId)
  }
}

/** Rereads only the workspaces a scoped write named. False when one of them has no refs. */
function applyDeltaKeys(
  slot: SessionRefsSlot,
  session: WorkspaceSessionState,
  deltaKeys: Iterable<string>,
  refsOf: WorkspaceRefsOf
): boolean {
  for (const key of deltaKeys) {
    const membership = workspaceMembership(session, key)
    if (membership !== (slot.membership.get(key) ?? 0)) {
      slot.keys = null
    }
    if (membership === 0) {
      slot.refs.delete(key)
      slot.membership.delete(key)
      continue
    }
    slot.membership.set(key, membership)
    const held = refsOf(session, key)
    if (!held) {
      return false
    }
    if (slot.refs.get(key) !== held) {
      slot.refs.set(key, held)
    }
  }
  slot.session = session
  return true
}

const membershipOf = (
  session: WorkspaceSessionState,
  keys: readonly string[]
): Map<string, number> => {
  const membership = new Map<string, number>()
  for (const key of keys) {
    membership.set(key, workspaceMembership(session, key))
  }
  return membership
}

/** Walks every workspace, rereading those whose inputs changed. False when one of them has no refs. */
function rescanSlot(
  slot: SessionRefsSlot,
  session: WorkspaceSessionState,
  keys: string[],
  refsOf: WorkspaceRefsOf
): boolean {
  const { session: previous, refs } = slot
  const sameLayoutsMap = session.terminalLayoutsByTabId === previous.terminalLayoutsByTabId
  for (const key of keys) {
    if (refs.has(key) && sameWorkspaceInputs(previous, session, key, sameLayoutsMap)) {
      continue
    }
    const held = refsOf(session, key)
    if (!held) {
      return false
    }
    if (refs.get(key) !== held) {
      refs.set(key, held)
    }
  }
  if (refs.size > keys.length) {
    const kept = new Set(keys)
    for (const key of refs.keys()) {
      if (!kept.has(key)) {
        refs.delete(key)
      }
    }
  }
  if (!sameWorkspaceMaps(previous, session)) {
    slot.membership = membershipOf(session, keys)
  }
  slot.session = session
  slot.keys = keys
  return true
}

function createSlot(
  session: WorkspaceSessionState,
  refsOf: WorkspaceRefsOf
): SessionRefsSlot | null {
  const keys = workspaceKeys(session)
  const refs = buildFreshSessionRefs(session, keys, refsOf)
  return refs && { session, keys, refs, membership: membershipOf(session, keys) }
}

/** The partition's refs, from the cheapest source that is still right; null when they cannot be known. */
export function cachedSessionRefs(
  session: WorkspaceSessionState,
  refsOf: WorkspaceRefsOf,
  partitionId: WorkspaceSessionPartitionId
): CachedSessionRefs | null {
  if (Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0) {
    return null
  }
  const slotKey: string = partitionId
  const dropSlot = (): null => {
    cachedSlots.delete(slotKey)
    return null
  }

  const slot = cachedSlots.get(slotKey)
  if (!slot) {
    if (evictedSlotKeys.has(slotKey)) {
      recordLayoutFallback('session_refs_cache.full_scan')
    }
    const created = createSlot(session, refsOf)
    return created && touchSlot(slotKey, created)
  }
  if (slot.session === session) {
    return touchSlot(slotKey, slot)
  }

  const deltaKeys = patchDeltaKeysBetween(slot.session, session, slot.refs)
  if (deltaKeys !== null) {
    return applyDeltaKeys(slot, session, deltaKeys, refsOf) ? touchSlot(slotKey, slot) : dropSlot()
  }

  const sameMaps = sameWorkspaceMaps(slot.session, session)
  if (sameMaps && session.terminalLayoutsByTabId === slot.session.terminalLayoutsByTabId) {
    slot.session = session
    return touchSlot(slotKey, slot)
  }

  const keys = sameMaps && slot.keys ? slot.keys : workspaceKeys(session)
  // Avoid evicting this partition's large cached index when inspecting a tiny sliced session.
  if (slot.refs.size > MAX_SLICED_WORKSPACES && keys.length <= MAX_SLICED_WORKSPACES) {
    const refs = buildFreshSessionRefs(session, keys, refsOf)
    if (!refs) {
      return null
    }
    return { refs, keys: () => keys }
  }

  recordLayoutFallback('session_refs_cache.full_scan')
  return rescanSlot(slot, session, keys, refsOf) ? touchSlot(slotKey, slot) : dropSlot()
}
