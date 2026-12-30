import type { RemoveWorktreeResult } from '#shared/worktree/create-types'

// Proof that the teardown gate refused, carried as data so no message text can claim it.
export const STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND =
  'worktree_structured_session_teardown_refused'

export type StructuredSessionTeardownRefusal = {
  kind: typeof STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND
  /** Read after the close attempt: `live` saw a session still attached. */
  observation: 'live' | 'unverifiable'
  nestedBranchRecoveries?: RemoveWorktreeResult['nestedBranchRecoveries']
}

/** Thrown only by the proof-requiring teardown gate, which every removal runs before deleting checkout files. */
export class StructuredSessionTeardownRefusedError extends Error {
  readonly data: StructuredSessionTeardownRefusal

  constructor(
    message: string,
    observation: StructuredSessionTeardownRefusal['observation'],
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'StructuredSessionTeardownRefusedError'
    this.data = { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation }
  }
}

/** Strict: unknown kind or observation reads as no proof. */
export function readStructuredSessionTeardownRefusal(
  data: unknown
): StructuredSessionTeardownRefusal | null {
  if (typeof data !== 'object' || data === null || !('kind' in data) || !('observation' in data)) {
    return null
  }
  if (data.kind !== STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND) {
    return null
  }
  if (data.observation !== 'live' && data.observation !== 'unverifiable') {
    return null
  }
  const refusal: StructuredSessionTeardownRefusal = {
    kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND,
    observation: data.observation
  }
  if ('nestedBranchRecoveries' in data && Array.isArray(data.nestedBranchRecoveries)) {
    refusal.nestedBranchRecoveries = data.nestedBranchRecoveries
  }
  return refusal
}

/** Electron keeps only an Error's message, so the local handler answers a refusal as a value. */
export type WorktreeRemovalRefusedReply = {
  refused: StructuredSessionTeardownRefusal
  message: string
}
