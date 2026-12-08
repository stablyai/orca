// Bounded multi-slot ReverseIndexedMap of workspace share refs, updated incrementally across scoped writes per partition.

import { ReverseIndexedMap } from '../../collections/reverse-indexed-map'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { recordLayoutFallback } from '../layout-fallback-counters'
import { workspaceKeys } from './workspace-layout-load'
import { workspaceMembership } from './workspace-layout-load-slice'
import {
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

/** MRU-ordered slots (index 0 = most recently used, bounded by MAX_CACHED_SESSION_SLOTS). */
const cachedSlots: SessionRefsSlot[] = []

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

function promoteSlot(index: number): SessionRefsSlot {
  const slot = cachedSlots[index]!
  for (let i = index; i > 0; i -= 1) {
    cachedSlots[i] = cachedSlots[i - 1]!
  }
  cachedSlots[0] = slot
  return slot
}

function finishSlotHit(index: number): CachedSessionRefs {
  const slot = promoteSlot(index)
  return { refs: slot.refs, keys: lazyKeys(slot) }
}

function findOldestSmallSlotIndex(): number {
  for (let i = cachedSlots.length - 1; i >= 0; i -= 1) {
    if (cachedSlots[i]!.refs.size <= MAX_SLICED_WORKSPACES) {
      return i
    }
  }
  return -1
}

export function cachedSessionRefs(
  session: WorkspaceSessionState,
  refsOf: WorkspaceRefsOf
): CachedSessionRefs | null {
  if (Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0) {
    return null
  }
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    const order = workspaceKeys(session)
    const fresh = buildFreshSessionRefs(session, order, refsOf)
    return fresh ? { refs: fresh, keys: () => order } : null
  }
  for (let i = 0; i < cachedSlots.length; i += 1) {
    if (cachedSlots[i]!.session === session) {
      consumeLatestDeltaSession(session)
      return finishSlotHit(i)
    }
  }
  for (let i = 0; i < cachedSlots.length; i += 1) {
    const slot = cachedSlots[i]!
    const deltaKeys = patchDeltaKeysBetween(slot.session, session, slot.refs)
    if (deltaKeys === null) {
      continue
    }
    consumeLatestDeltaSession(session)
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
        cachedSlots.splice(i, 1)
        return null
      }
      if (slot.refs.get(key) !== held) {
        slot.refs.set(key, held)
      }
    }
    slot.session = session
    return finishSlotHit(i)
  }
  let sameMapsIndex = -1
  for (let i = 0; i < cachedSlots.length; i += 1) {
    const slot = cachedSlots[i]!
    if (!sameWorkspaceMaps(slot.session, session)) {
      continue
    }
    if (slot.session.terminalLayoutsByTabId === session.terminalLayoutsByTabId) {
      consumeLatestDeltaSession(session)
      slot.session = session
      return finishSlotHit(i)
    }
    if (sameMapsIndex === -1) {
      sameMapsIndex = i
    }
  }
  const sameMapsSlot = sameMapsIndex >= 0 ? cachedSlots[sameMapsIndex]! : null
  const keys = sameMapsSlot?.keys ?? workspaceKeys(session)
  const atCapacity = cachedSlots.length >= MAX_CACHED_SESSION_SLOTS
  const smallEvictIndex =
    !sameMapsSlot && atCapacity && keys.length <= MAX_SLICED_WORKSPACES
      ? findOldestSmallSlotIndex()
      : -1
  // Never evict a large partition slot when all slots hold large partitions and a tiny slice arrives.
  if (!sameMapsSlot && atCapacity && keys.length <= MAX_SLICED_WORKSPACES && smallEvictIndex < 0) {
    const local = buildFreshSessionRefs(session, keys, refsOf)
    return local ? { refs: local, keys: () => keys } : null
  }
  recordLayoutFallback('session_refs_cache.full_scan')
  const prevSession = sameMapsSlot?.session ?? null
  const refs: SessionRefsIndex = sameMapsSlot
    ? sameMapsSlot.refs
    : new ReverseIndexedMap((value) => value)
  const membership = sameMapsSlot ? sameMapsSlot.membership : new Map<string, number>()
  for (const key of keys) {
    if (!sameMapsSlot) {
      membership.set(key, workspaceMembership(session, key))
    }
    if (prevSession && refs.has(key) && sameWorkspaceInputs(prevSession, session, key, false)) {
      continue
    }
    const held = refsOf(session, key)
    if (!held) {
      if (sameMapsSlot) {
        cachedSlots.splice(sameMapsIndex, 1)
      }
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
  if (sameMapsSlot) {
    sameMapsSlot.session = session
    sameMapsSlot.keys = keys
    sameMapsSlot.membership = membership
    return finishSlotHit(sameMapsIndex)
  }
  if (atCapacity) {
    if (smallEvictIndex >= 0) {
      cachedSlots.splice(smallEvictIndex, 1)
    } else {
      cachedSlots.pop()
    }
  }
  cachedSlots.unshift({ session, keys, refs, membership })
  return finishSlotHit(0)
}
