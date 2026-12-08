// Per-session WeakMap delta lineage for incremental session-refs updates without retaining old snapshots.

import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import type { SessionRefsIndex } from './workspace-layout-session-refs-cache'

export const MAX_SESSION_PATCH_DELTA_CHAIN = 64

type SessionDeltaLog = {
  nextRevision: number
  entries: { revision: number; keys: readonly string[]; refs?: readonly string[] }[]
}

const sessionPatchRevisions = /* @__PURE__ */ new WeakMap<
  WorkspaceSessionState,
  { log: SessionDeltaLog; revision: number }
>()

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
  const prevInfo = sessionPatchRevisions.get(previous)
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

/** Collect worktree keys touched between `previous` and `current` when no step carried cross-workspace `refs`. */
export function patchDeltaWorktreeKeysBetween(
  previous: WorkspaceSessionState,
  current: WorkspaceSessionState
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
    if (entry.refs && entry.refs.length > 0) {
      return null
    }
    for (const key of entry.keys) {
      keys.add(key)
    }
  }
  return keys
}
