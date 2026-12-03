// Cached single-session ReverseIndexedMap of workspace share refs, updated incrementally when writes touch known keys.

import { ReverseIndexedMap } from '../../collections/reverse-indexed-map'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { workspaceKeys } from './workspace-layout-load'
import { workspaceMembership } from './workspace-layout-load-slice'

export type SessionRefsIndex = ReverseIndexedMap<string, ReadonlySet<string>, string>

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
export const MAX_SLICED_WORKSPACES = 64

let lastSession: WorkspaceSessionState | null = null
let lastSessionKeys: string[] | null = null
let lastSessionRefs: SessionRefsIndex | null = null

/** Single-slot pending patch delta so consecutive command commits never retain a chain of old sessions. */
let pendingDelta: {
  previous: WorkspaceSessionState
  next: WorkspaceSessionState
  keys: readonly string[]
} | null = null

/** Record that `next` differs from `previous` only on `keys`, so cached refs update only those keys. */
export function noteSlicedSessionPatch(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState,
  keys: readonly string[]
): void {
  if (next !== previous && keys.length > 0) {
    pendingDelta = { previous, next, keys }
  }
}

export function hasPendingSessionPatchDeltaFor(session: WorkspaceSessionState): boolean {
  return pendingDelta?.next === session
}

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

function buildFreshRefs(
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

export function cachedSessionRefs(
  session: WorkspaceSessionState,
  refsOf: (session: WorkspaceSessionState, key: string) => Set<string> | null
): { refs: SessionRefsIndex; keys: readonly string[] } | null {
  if (Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0) {
    return null
  }
  if (session === lastSession && lastSessionRefs && lastSessionKeys) {
    return { refs: lastSessionRefs, keys: lastSessionKeys }
  }
  const delta = pendingDelta?.next === session ? pendingDelta : null
  if (
    delta &&
    delta.previous === lastSession &&
    lastSessionRefs &&
    lastSessionKeys &&
    delta.keys.every(
      (key) =>
        lastSessionRefs!.has(key) &&
        workspaceMembership(session, key) === workspaceMembership(delta.previous, key)
    )
  ) {
    pendingDelta = null
    for (const key of delta.keys) {
      const held = refsOf(session, key)
      if (!held) {
        lastSession = null
        lastSessionKeys = null
        return null
      }
      if (lastSessionRefs.get(key) !== held) {
        lastSessionRefs.set(key, held)
      }
    }
    lastSession = session
    return { refs: lastSessionRefs, keys: lastSessionKeys }
  }
  const sameMaps = lastSession !== null && sameWorkspaceMaps(lastSession, session)
  const sameLayoutsMap =
    lastSession !== null && session.terminalLayoutsByTabId === lastSession.terminalLayoutsByTabId
  if (sameMaps && sameLayoutsMap && lastSessionRefs && lastSessionKeys) {
    pendingDelta = null
    lastSession = session
    return { refs: lastSessionRefs, keys: lastSessionKeys }
  }
  const keys = sameMaps && lastSessionKeys ? lastSessionKeys : workspaceKeys(session)
  // Avoid evicting a large partition's cached index when inspecting a tiny sliced session.
  if (
    lastSessionRefs &&
    lastSessionRefs.size > MAX_SLICED_WORKSPACES &&
    keys.length <= MAX_SLICED_WORKSPACES
  ) {
    const local = buildFreshRefs(session, keys, refsOf)
    return local ? { refs: local, keys } : null
  }
  const prevSession = lastSession
  const refs: SessionRefsIndex = (lastSessionRefs ??= new ReverseIndexedMap((value) => value))
  for (const key of keys) {
    if (
      prevSession &&
      refs.has(key) &&
      sameWorkspaceInputs(prevSession, session, key, sameLayoutsMap)
    ) {
      continue
    }
    const held = refsOf(session, key)
    if (!held) {
      lastSession = null
      lastSessionKeys = null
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
      }
    }
  }
  pendingDelta = null
  lastSession = session
  lastSessionKeys = keys
  return { refs, keys }
}
