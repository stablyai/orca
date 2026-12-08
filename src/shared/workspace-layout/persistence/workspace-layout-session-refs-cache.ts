// Cached single-session ReverseIndexedMap of workspace share refs, updated incrementally across a bounded lineage of scoped writes.

import { ReverseIndexedMap } from '../../collections/reverse-indexed-map'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { recordLayoutFallback } from '../layout-fallback-counters'
import { workspaceKeys } from './workspace-layout-load'
import { workspaceMembership } from './workspace-layout-load-slice'

export type SessionRefsIndex = ReverseIndexedMap<string, ReadonlySet<string>, string>

/** Past this many tied workspaces a whole load is as cheap and simpler to trust. */
export const MAX_SLICED_WORKSPACES = 64

export const MAX_SESSION_PATCH_DELTA_CHAIN = 16

type SessionDeltaLog = {
  nextRevision: number
  entries: { revision: number; keys: readonly string[]; refs?: readonly string[] }[]
}

/** Per-session lineage handle: holds only bounded string-key entries and never retains earlier sessions. */
const sessionPatchRevisions = /* @__PURE__ */ new WeakMap<
  WorkspaceSessionState,
  { log: SessionDeltaLog; revision: number }
>()

let lastSession: WorkspaceSessionState | null = null
let lastSessionKeys: string[] | null = null
let lastSessionRefs: SessionRefsIndex | null = null
let lastMembership = /* @__PURE__ */ new Map<string, number>()

/** Latest session recorded by noteSlicedSessionPatch, cleared when consumed by cachedSessionRefs. */
let latestDeltaSession: WorkspaceSessionState | null = null

/** Record that `next` differs from `previous` only on `keys` and workspaces holding `refs` (empty when workspace refs are unchanged). */
export function noteSlicedSessionPatch(
  previous: WorkspaceSessionState,
  next: WorkspaceSessionState,
  keys: readonly string[],
  refs?: readonly string[]
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || next === previous) {
    return
  }
  const hasRefs = refs !== undefined && refs.length > 0
  const prevInfo = ORCA_LAYOUT_OWNER_IS_MAIN ? sessionPatchRevisions.get(previous) : undefined
  if (prevInfo && prevInfo.revision === prevInfo.log.nextRevision) {
    const revision = ++prevInfo.log.nextRevision
    prevInfo.log.entries.push(hasRefs ? { revision, keys, refs } : { revision, keys })
    if (prevInfo.log.entries.length > MAX_SESSION_PATCH_DELTA_CHAIN) {
      prevInfo.log.entries.shift()
    }
    sessionPatchRevisions.set(next, { log: prevInfo.log, revision })
  } else {
    const log: SessionDeltaLog = {
      nextRevision: 1,
      entries: [hasRefs ? { revision: 1, keys, refs } : { revision: 1, keys }]
    }
    sessionPatchRevisions.set(previous, { log, revision: 0 })
    sessionPatchRevisions.set(next, { log, revision: 1 })
  }
  latestDeltaSession = next
}

export function hasPendingSessionPatchDeltaFor(session: WorkspaceSessionState): boolean {
  return latestDeltaSession === session
}

/** Collect keys touched between `previous` and `current` along a single bounded lineage; null on fork, cap overflow, or unknown write. */
function patchDeltaKeysBetween(
  previous: WorkspaceSessionState,
  current: WorkspaceSessionState,
  refsIndex: SessionRefsIndex
): Set<string> | null {
  const prevInfo = sessionPatchRevisions.get(previous)
  const currInfo = sessionPatchRevisions.get(current)
  if (
    !prevInfo ||
    !currInfo ||
    prevInfo.log !== currInfo.log ||
    currInfo.revision <= prevInfo.revision
  ) {
    return null
  }
  const { entries } = currInfo.log
  if (
    entries.length === 0 ||
    currInfo.revision - prevInfo.revision > MAX_SESSION_PATCH_DELTA_CHAIN ||
    entries[0]!.revision > prevInfo.revision + 1
  ) {
    return null
  }
  const keys = new Set<string>()
  for (const entry of entries) {
    if (entry.revision <= prevInfo.revision) {
      continue
    }
    if (entry.revision > currInfo.revision) {
      break
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
    if (entry.refs) {
      for (const ref of entry.refs) {
        for (const key of refsIndex.keysFor(ref)) {
          keys.add(key)
        }
      }
    }
  }
  return keys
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

const lazyKeys = (session: WorkspaceSessionState): (() => readonly string[]) => {
  return () => (lastSessionKeys ??= workspaceKeys(session))
}

export function cachedSessionRefs(
  session: WorkspaceSessionState,
  refsOf: (session: WorkspaceSessionState, key: string) => Set<string> | null
): CachedSessionRefs | null {
  if (Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0) {
    return null
  }
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    const order = workspaceKeys(session)
    const fresh = buildFreshSessionRefs(session, order, refsOf)
    return fresh ? { refs: fresh, keys: () => order } : null
  }
  if (session === lastSession && lastSessionRefs) {
    return { refs: lastSessionRefs, keys: lazyKeys(session) }
  }
  if (lastSession && lastSessionRefs) {
    const deltaKeys = patchDeltaKeysBetween(lastSession, session, lastSessionRefs)
    const canApplyDelta =
      deltaKeys !== null &&
      (ORCA_LAYOUT_OWNER_IS_MAIN ||
        (latestDeltaSession === session &&
          [...deltaKeys].every(
            (key) =>
              lastSessionRefs!.has(key) &&
              workspaceMembership(session, key) === (lastMembership.get(key) ?? 0)
          )))
    if (canApplyDelta) {
      if (latestDeltaSession === session) {
        latestDeltaSession = null
      }
      for (const key of deltaKeys) {
        const membership = workspaceMembership(session, key)
        const prevMembership = lastMembership.get(key) ?? 0
        if (membership !== prevMembership) {
          lastSessionKeys = null
        }
        if (membership === 0) {
          lastSessionRefs.delete(key)
          lastMembership.delete(key)
          continue
        }
        lastMembership.set(key, membership)
        const held = refsOf(session, key)
        if (!held) {
          lastSession = null
          lastSessionKeys = null
          lastMembership = new Map()
          return null
        }
        if (lastSessionRefs.get(key) !== held) {
          lastSessionRefs.set(key, held)
        }
      }
      lastSession = session
      return { refs: lastSessionRefs, keys: lazyKeys(session) }
    }
  }
  const sameMaps = lastSession !== null && sameWorkspaceMaps(lastSession, session)
  const sameLayoutsMap =
    lastSession !== null && session.terminalLayoutsByTabId === lastSession.terminalLayoutsByTabId
  if (sameMaps && sameLayoutsMap && lastSessionRefs) {
    if (latestDeltaSession === session) {
      latestDeltaSession = null
    }
    lastSession = session
    return { refs: lastSessionRefs, keys: lazyKeys(session) }
  }
  const keys = sameMaps && lastSessionKeys ? lastSessionKeys : workspaceKeys(session)
  // Avoid evicting a large partition's cached index when inspecting a tiny sliced session.
  if (
    lastSessionRefs &&
    lastSessionRefs.size > MAX_SLICED_WORKSPACES &&
    keys.length <= MAX_SLICED_WORKSPACES
  ) {
    const local = buildFreshSessionRefs(session, keys, refsOf)
    return local ? { refs: local, keys: () => keys } : null
  }
  recordLayoutFallback('session_refs_cache.full_scan')
  const prevSession = lastSession
  const refs: SessionRefsIndex = (lastSessionRefs ??= new ReverseIndexedMap((value) => value))
  const membership = sameMaps && prevSession ? lastMembership : new Map<string, number>()
  for (const key of keys) {
    if (!sameMaps || !prevSession) {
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
      lastSession = null
      lastSessionKeys = null
      lastMembership = new Map()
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
  if (latestDeltaSession === session) {
    latestDeltaSession = null
  }
  lastSession = session
  lastSessionKeys = keys
  lastMembership = membership
  return { refs, keys: lazyKeys(session) }
}
