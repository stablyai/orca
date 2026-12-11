// Bounded per-partition ReverseIndexedMap of workspace share refs, updated incrementally across scoped writes.

import { ReverseIndexedMap } from '../../collections/reverse-indexed-map'
import type { WorkspaceSessionPartitionId } from '../../workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { recordLayoutFallback } from '../layout-fallback-counters'
import { workspaceKeys } from './workspace-layout-load'
import { workspaceMembership } from './workspace-layout-load-slice'
import {
  clearLatestDeltaSession,
  consumeLatestDeltaSession,
  hasPendingSessionPatchDeltaFor,
  MAX_SESSION_PATCH_DELTA_CHAIN,
  noteSlicedSessionPatch,
  patchDeltaKeysBetween
} from './workspace-layout-session-patch-lineage'

export { hasPendingSessionPatchDeltaFor, MAX_SESSION_PATCH_DELTA_CHAIN, noteSlicedSessionPatch }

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
  clearLatestDeltaSession()
}

export function cachedSessionRefs(
  session: WorkspaceSessionState,
  refsOf: WorkspaceRefsOf,
  partitionId: WorkspaceSessionPartitionId
): CachedSessionRefs | null {
  if (Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0) {
    return null
  }
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    const order = workspaceKeys(session)
    const fresh = buildFreshSessionRefs(session, order, refsOf)
    return fresh ? { refs: fresh, keys: () => order } : null
  }
  const slotKey: string = partitionId
  const existing = cachedSlots.get(slotKey) ?? null
  if (existing && existing.session === session) {
    consumeLatestDeltaSession(session)
    return touchSlot(slotKey, existing)
  }
  if (existing) {
    const deltaKeys = patchDeltaKeysBetween(existing.session, session, existing.refs)
    if (deltaKeys !== null) {
      consumeLatestDeltaSession(session)
      for (const key of deltaKeys) {
        const membership = workspaceMembership(session, key)
        if (membership !== (existing.membership.get(key) ?? 0)) {
          existing.keys = null
        }
        if (membership === 0) {
          existing.refs.delete(key)
          existing.membership.delete(key)
          continue
        }
        existing.membership.set(key, membership)
        const held = refsOf(session, key)
        if (!held) {
          cachedSlots.delete(slotKey)
          return null
        }
        if (existing.refs.get(key) !== held) {
          existing.refs.set(key, held)
        }
      }
      existing.session = session
      return touchSlot(slotKey, existing)
    }
  }
  const sameMaps = existing !== null && sameWorkspaceMaps(existing.session, session)
  const sameLayoutsMap =
    existing !== null && session.terminalLayoutsByTabId === existing.session.terminalLayoutsByTabId
  if (existing && sameMaps && sameLayoutsMap) {
    consumeLatestDeltaSession(session)
    existing.session = session
    return touchSlot(slotKey, existing)
  }
  const keys = sameMaps && existing.keys ? existing.keys : workspaceKeys(session)
  // Avoid evicting this partition's large cached index when inspecting a tiny sliced session.
  if (
    existing &&
    existing.refs.size > MAX_SLICED_WORKSPACES &&
    keys.length <= MAX_SLICED_WORKSPACES
  ) {
    const local = buildFreshSessionRefs(session, keys, refsOf)
    return local ? { refs: local, keys: () => keys } : null
  }
  if (existing !== null || evictedSlotKeys.has(slotKey)) {
    recordLayoutFallback('session_refs_cache.full_scan')
  }
  const prevSession = existing?.session ?? null
  const refs: SessionRefsIndex = existing ? existing.refs : new ReverseIndexedMap((value) => value)
  const membership = sameMaps && existing ? existing.membership : new Map<string, number>()
  for (const key of keys) {
    if (!sameMaps || !existing) {
      membership.set(key, workspaceMembership(session, key))
    }
    if (
      prevSession &&
      refs.has(key) &&
      sameWorkspaceInputs(prevSession, session, key, sameLayoutsMap)
    ) {
      continue
    }
    const held = refsOf(session, key)
    if (!held) {
      cachedSlots.delete(slotKey)
      return null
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
        membership.delete(key)
      }
    }
  }
  consumeLatestDeltaSession(session)
  const slot: SessionRefsSlot = existing
    ? Object.assign(existing, { session, keys, membership })
    : { session, keys, refs, membership }
  return touchSlot(slotKey, slot)
}
