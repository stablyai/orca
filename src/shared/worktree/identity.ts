import { parseExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'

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
const WT2_IDENTITY_RE = /^wt2:([^:]+):([^:]+)$/
// Exact character class produced by encodeURIComponent (ECMA-262 uriUnescaped + percent escapes).
const ENCODED_IDENTITY_PART_RE = /^[A-Za-z0-9._~!'()*%-]+$/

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

/** Strictly parses `wt2:<encodedHost>:<encodedInstance>` produced by `canonicalWorktreeIdentity`. */
export function parseCanonicalWorktreeIdentity(
  identity: string,
  options?: { allowNoncanonicalEncoding?: boolean }
): { executionHostId: ExecutionHostId; instanceId: string } | null {
  const match = WT2_IDENTITY_RE.exec(identity)
  if (
    !match ||
    !ENCODED_IDENTITY_PART_RE.test(match[1]) ||
    !ENCODED_IDENTITY_PART_RE.test(match[2])
  ) {
    return null
  }
  try {
    const rawHost = decodeURIComponent(match[1])
    const instanceId = decodeURIComponent(match[2])
    const parsedHost = parseExecutionHostId(rawHost)
    if (!parsedHost || parsedHost.id !== rawHost || !instanceId) {
      return null
    }
    if (
      !options?.allowNoncanonicalEncoding &&
      canonicalWorktreeIdentity({
        worktreeId: '',
        executionHostId: parsedHost.id,
        instanceId
      }) !== identity
    ) {
      return null
    }
    return { executionHostId: parsedHost.id, instanceId }
  } catch {
    return null
  }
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
