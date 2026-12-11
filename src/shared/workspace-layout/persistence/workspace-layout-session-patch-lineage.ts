// Per-session WeakMap delta lineage for incremental session-refs updates without retaining old snapshots.

import { createDeltaLineage } from '../../collections/delta-lineage'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import type { SessionRefsIndex } from './workspace-layout-session-refs-cache'

export const MAX_SESSION_PATCH_DELTA_CHAIN = 64

const sessionPatchLineage = /* @__PURE__ */ createDeltaLineage<
  WorkspaceSessionState,
  { keys: readonly string[]; refs?: readonly string[] }
>(MAX_SESSION_PATCH_DELTA_CHAIN)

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
  sessionPatchLineage.record(
    previous,
    next,
    refs !== undefined && refs.length > 0 ? { keys, refs } : { keys }
  )
  latestDeltaSession = next
}

export function hasPendingSessionPatchDeltaFor(session: WorkspaceSessionState): boolean {
  return latestDeltaSession === session
}

export function consumeLatestDeltaSession(session: WorkspaceSessionState): void {
  if (latestDeltaSession === session) {
    latestDeltaSession = null
  }
}

export function clearLatestDeltaSession(): void {
  latestDeltaSession = null
}

/** Collect keys touched between `previous` and `current` along a single bounded lineage; null on fork, cap overflow, or unknown write. */
export function patchDeltaKeysBetween(
  previous: WorkspaceSessionState,
  current: WorkspaceSessionState,
  refsIndex: SessionRefsIndex
): Set<string> | null {
  const entries = sessionPatchLineage.between(previous, current)
  if (!entries) {
    return null
  }
  const keys = new Set<string>()
  for (const entry of entries) {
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

/** Collect worktree keys touched between `previous` and `current` when no step carried cross-workspace `refs`. */
export function patchDeltaWorktreeKeysBetween(
  previous: WorkspaceSessionState,
  current: WorkspaceSessionState
): Set<string> | null {
  const entries = sessionPatchLineage.between(previous, current)
  if (!entries) {
    return null
  }
  const keys = new Set<string>()
  for (const entry of entries) {
    if (entry.refs && entry.refs.length > 0) {
      return null
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return keys
}
