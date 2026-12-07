import type { ExecutionHostId } from '../execution-host/execution-host'

/** Stable fields needed to identify one checkout occupant. */
export type WorktreeIdentityRef = {
  /** Existing repo/path locator; mutable when the folder moves. */
  worktreeId: string
  /** Host that owns execution for this checkout. */
  executionHostId: ExecutionHostId
  /** Durable identity for this checkout occupant. */
  instanceId: string
}
export type WorktreeIdentity = Omit<WorktreeIdentityRef, 'worktreeId'> & {
  key: string
}

const UNESCAPED_IDENTITY_PART = /^[A-Za-z0-9._~-]+$/

/** Exclude the mutable locator so folder renames preserve occupant identity. */
export function canonicalWorktreeIdentity(ref: WorktreeIdentityRef): string {
  const host = UNESCAPED_IDENTITY_PART.test(ref.executionHostId)
    ? ref.executionHostId
    : encodeURIComponent(ref.executionHostId)
  const instance = UNESCAPED_IDENTITY_PART.test(ref.instanceId)
    ? ref.instanceId
    : encodeURIComponent(ref.instanceId)
  return `wt2:${host}:${instance}`
}
export function createWorktreeIdentity(ref: WorktreeIdentityRef): WorktreeIdentity {
  return {
    key: canonicalWorktreeIdentity(ref),
    executionHostId: ref.executionHostId,
    instanceId: ref.instanceId
  }
}

/** The identity key a worktree's metadata gives it, as `mergeWorktree` derives `identity.key`. */
export function worktreeMetaIdentityKey(
  worktreeId: string,
  meta: { instanceId?: string; hostId?: ExecutionHostId } | undefined
): string | undefined {
  return meta?.instanceId && meta.hostId
    ? canonicalWorktreeIdentity({
        worktreeId,
        executionHostId: meta.hostId,
        instanceId: meta.instanceId
      })
    : undefined
}
