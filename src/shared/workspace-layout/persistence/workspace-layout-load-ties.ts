// Tie the workspaces one partition's Loader reads together, and load a slice holding exactly those: the Loader ties
// workspaces only through shared rows, pane ids, terminals, worktree ids (and commands through tab and group ids).

import type { WorkspaceSessionPartitionId } from '../../workspace-session/teammate-homes-session-partition'
import { ReverseIndexedMap } from '../../collections/reverse-indexed-map'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { loadWorkspaceLayoutWithoutReport, workspaceKeys } from './workspace-layout-load'
import {
  loadedShareRefs,
  sliceWorkspaceSession,
  storedShareRefs
} from './workspace-layout-load-slice'
import {
  buildFreshSessionRefs,
  cachedSessionRefs,
  MAX_SLICED_WORKSPACES,
  type CachedSessionRefs,
  type SessionRefsIndex
} from './workspace-layout-session-refs-cache'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext
} from './workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'

export const tabShareRef = (tabId: string): string => `tab:${tabId}`
export const groupShareRef = (groupId: string): string => `group:${groupId}`
export const pageShareRef = (pageId: string): string => `page:${pageId}`

/** Loader refs plus the tab, group and browser page ids commands check across workspaces. */
function workspaceRefs(session: WorkspaceSessionState, key: string): Set<string> | null {
  const stored = storedShareRefs(session, key)
  if (!stored) {
    return null
  }
  for (const tab of session.unifiedTabs?.[key] ?? []) {
    stored.refs.add(tabShareRef(tab.id))
    stored.refs.add(tabShareRef(tab.entityId))
  }
  for (const group of session.tabGroups?.[key] ?? []) {
    stored.refs.add(groupShareRef(group.id))
  }
  for (const browserTab of session.browserTabsByWorktree?.[key] ?? []) {
    stored.refs.add(tabShareRef(browserTab.id))
    for (const pageId of browserTab.pageIds ?? []) {
      stored.refs.add(pageShareRef(pageId))
    }
  }
  return stored.refs
}

/** A workspace's refs, kept while the records they came from are the same objects (writes replace what they change). */
type RefsMemo = { inputs: readonly unknown[]; refs: Set<string> | null }
/** Keyed on a workspace's own records, so a deleted workspace's entry goes with them. */
const refsMemo = /* @__PURE__ */ new WeakMap<object, RefsMemo>()

export function memoizedWorkspaceRefs(
  session: WorkspaceSessionState,
  key: string
): Set<string> | null {
  const rows = session.tabsByWorktree?.[key]
  const inputs: readonly unknown[] = [
    key,
    rows,
    session.unifiedTabs?.[key],
    session.tabGroups?.[key],
    session.openFilesByWorktree?.[key],
    session.browserTabsByWorktree?.[key],
    ...(rows ?? []).map((row) => session.terminalLayoutsByTabId?.[row.id])
  ]
  const owner = inputs.find((input): input is object => typeof input === 'object' && !!input)
  if (!owner) {
    return workspaceRefs(session, key)
  }
  const memo = refsMemo.get(owner)
  if (
    memo &&
    memo.inputs.length === inputs.length &&
    memo.inputs.every((input, index) => input === inputs[index])
  ) {
    return memo.refs
  }
  const refs = workspaceRefs(session, key)
  refsMemo.set(owner, { inputs, refs })
  return refs
}

function freshSingleSessionRefs(session: WorkspaceSessionState): CachedSessionRefs | null {
  if (hasLegacyTombstones(session)) {
    return null
  }
  const order = workspaceKeys(session)
  const refs = buildFreshSessionRefs(session, order, workspaceRefs)
  return refs ? { refs, keys: () => order } : null
}

export function cachedSessionRefsForSession(
  session: WorkspaceSessionState,
  partitionId: WorkspaceSessionPartitionId
): CachedSessionRefs | null {
  return ORCA_LAYOUT_OWNER_IS_MAIN
    ? cachedSessionRefs(session, memoizedWorkspaceRefs, partitionId)
    : freshSingleSessionRefs(session)
}

/** Fresh full-partition refs index for cache-oracle verification against cachedSessionRefsForSession. */
export function buildFreshSessionRefsForSession(
  session: WorkspaceSessionState
): SessionRefsIndex | null {
  if (hasLegacyTombstones(session)) {
    return null
  }
  return buildFreshSessionRefs(session, workspaceKeys(session), workspaceRefs)
}

const hasLegacyTombstones = (session: WorkspaceSessionState): boolean =>
  Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0

function combinedRefs(sessions: readonly WorkspaceSessionState[]): SessionRefsIndex | null {
  const refs: SessionRefsIndex = new ReverseIndexedMap((value) => value)
  for (const session of sessions) {
    if (hasLegacyTombstones(session)) {
      return null
    }
    for (const key of workspaceKeys(session)) {
      const held = ORCA_LAYOUT_OWNER_IS_MAIN
        ? memoizedWorkspaceRefs(session, key)
        : workspaceRefs(session, key)
      if (!held) {
        return null
      }
      const known = refs.get(key)
      refs.set(key, known ? new Set([...known, ...held]) : held)
    }
  }
  return refs
}

/** The workspaces a slice must hold, in each session's partition order, and the worktree ids their refs name. */
export type TiedWorkspaces = {
  tied: ReadonlySet<string>
  worktreeIds: ReadonlySet<string>
  /** Read before the next tie: a one-session index is reused by it. */
  refs: ReverseIndexedMap<string, ReadonlySet<string>, string>
  /** Partition-ordered keys of the single tied session when already computed. */
  orderedKeys?: readonly string[]
}

/**
 * The seed workspaces and every workspace sharing a ref with them in any of the sessions (one partition's
 * copies, e.g. main's and a window's). Null past the cap, with legacy surface tombstones, or for a row saved
 * before pane layouts, whose pane id comes from partition-wide records.
 */
/** Adaptive slice cap for window-view writes: up to 512 workspaces when at most 1/4 of a large partition. */
export const MAX_ADAPTIVE_SLICED_WORKSPACES = 512

/** Tie seed workspaces and refs using a caller-owned `SessionRefsIndex` (e.g. a batch working index). */
export function tieWorkspacesWithRefs(
  refs: SessionRefsIndex,
  resolveOrderedKeys: (() => readonly string[]) | null,
  seedKeys: readonly string[],
  seedRefs: readonly string[],
  options?: { adaptiveCap?: boolean }
): TiedWorkspaces | null {
  const maxWorkspaces = options?.adaptiveCap
    ? Math.max(
        MAX_SLICED_WORKSPACES,
        Math.min(MAX_ADAPTIVE_SLICED_WORKSPACES, Math.floor(refs.size / 4))
      )
    : MAX_SLICED_WORKSPACES
  const tied = new Set<string>()
  const queue = [...seedRefs]
  const seen = new Set(queue)
  const visit = (key: string): boolean => {
    if (tied.has(key)) {
      return true
    }
    if (tied.size === maxWorkspaces) {
      return false
    }
    tied.add(key)
    for (const ref of refs.get(key)!) {
      if (!seen.has(ref)) {
        seen.add(ref)
        queue.push(ref)
      }
    }
    return true
  }
  for (const key of seedKeys) {
    if (refs.has(key) && !visit(key)) {
      return null
    }
  }
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) {
    for (const key of refs.keysFor(ref)) {
      if (!visit(key)) {
        return null
      }
    }
  }
  const worktreeIds = new Set(
    [...seen].flatMap((ref) => (ref.startsWith('worktree:') ? [ref.slice('worktree:'.length)] : []))
  )
  const orderedKeys =
    resolveOrderedKeys && tied.size <= 1
      ? [...tied]
      : resolveOrderedKeys
        ? resolveOrderedKeys().filter((key) => tied.has(key))
        : undefined
  return { tied, worktreeIds, refs, ...(orderedKeys ? { orderedKeys } : {}) }
}

export function tieWorkspaces(
  sessions: readonly WorkspaceSessionState[],
  seedKeys: readonly string[],
  seedRefs: readonly string[],
  partitionId: WorkspaceSessionPartitionId,
  options?: { adaptiveCap?: boolean }
): TiedWorkspaces | null {
  const single =
    sessions.length === 1
      ? ORCA_LAYOUT_OWNER_IS_MAIN
        ? cachedSessionRefs(sessions[0]!, memoizedWorkspaceRefs, partitionId)
        : freshSingleSessionRefs(sessions[0]!)
      : null
  const refs = sessions.length === 1 ? (single?.refs ?? null) : combinedRefs(sessions)
  if (!refs) {
    return null
  }
  return tieWorkspacesWithRefs(refs, single ? single.keys : null, seedKeys, seedRefs, options)
}

/** Load the tied workspaces of one session; null when a minted pane id or newly resolved worktree id ties one the slice left out. */
export function loadTiedSlice(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  { tied, worktreeIds, refs, orderedKeys }: TiedWorkspaces,
  context: WorkspaceLayoutLoadContext,
  options?: { forRead?: boolean }
): { loaded: LoadedWorkspaceLayout; slice: WorkspaceSessionState } | null {
  const keys = orderedKeys ?? workspaceKeys(session).filter((key) => tied.has(key))
  const slice = sliceWorkspaceSession(session, keys, worktreeIds, options)
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, slice, context)
  for (const key of keys) {
    const workspace = loaded.layout.workspaces[key]
    if (!workspace) {
      return null
    }
    for (const ref of loadedShareRefs(workspace)) {
      for (const sharer of refs.keysFor(ref)) {
        if (!tied.has(sharer)) {
          return null
        }
      }
    }
  }
  return { loaded, slice }
}
