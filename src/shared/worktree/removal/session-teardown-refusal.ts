import { isSafeGitRefName } from '../../git/status/git-status-upstream-ref'
import { worktreeIdsEqual } from '../id'
import { RUNNING_AGENT_SESSION_REMOVAL_PREFIX, WORKTREE_TEARDOWN_FORCE_HINT } from './removal'
import { readUnknownField } from './unknown-field'

export const WORKTREE_SESSION_TEARDOWN_REFUSAL = 'worktree-session-teardown-refusal' as const
export const WORKTREE_SESSION_TEARDOWN_REFUSAL_NAME = 'WorktreeSessionTeardownRefusal' as const

export type WorktreeSessionTeardownRefusalData = {
  kind: typeof WORKTREE_SESSION_TEARDOWN_REFUSAL
  /** Target whose own teardown refused; nested children and batch siblings carry their own ids. */
  worktreeId: string
  /** Read after the close attempt: 'live' only when a session was seen still attached. */
  observation: 'live' | 'unconfirmed'
  /** Refused before this attempt unlinks or deletes the refused checkout's files. */
  phase: 'before-checkout-file-deletion'
}

const DATA_KEYS = ['kind', 'observation', 'phase', 'worktreeId'] as const

/** Exact key set, exact literals, non-empty id; anything else (older, newer or foreign data) is not provenance. */
export function parseWorktreeSessionTeardownRefusalData(
  value: unknown
): WorktreeSessionTeardownRefusalData | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const keys = Object.keys(value).sort()
  if (keys.length !== DATA_KEYS.length || keys.some((key, index) => key !== DATA_KEYS[index])) {
    return null
  }
  const worktreeId = readUnknownField(value, 'worktreeId')
  const observation = readUnknownField(value, 'observation')
  return readUnknownField(value, 'kind') === WORKTREE_SESSION_TEARDOWN_REFUSAL &&
    readUnknownField(value, 'phase') === 'before-checkout-file-deletion' &&
    (observation === 'live' || observation === 'unconfirmed') &&
    typeof worktreeId === 'string' &&
    worktreeId.length > 0
    ? {
        kind: WORKTREE_SESSION_TEARDOWN_REFUSAL,
        phase: 'before-checkout-file-deletion',
        worktreeId,
        observation
      }
    : null
}

/** A destructive teardown refused because agent sessions stayed unclosed; nothing of this checkout was deleted yet. */
export class WorktreeSessionTeardownRefusal extends Error {
  readonly data: WorktreeSessionTeardownRefusalData

  constructor(
    message: string,
    refusal: Pick<WorktreeSessionTeardownRefusalData, 'worktreeId' | 'observation'>,
    options?: { cause?: unknown }
  ) {
    super(message, options)
    this.name = WORKTREE_SESSION_TEARDOWN_REFUSAL_NAME
    this.data = {
      kind: WORKTREE_SESSION_TEARDOWN_REFUSAL,
      phase: 'before-checkout-file-deletion',
      worktreeId: refusal.worktreeId,
      observation: refusal.observation
    }
  }
}

/** Main-side structural guard (bundle splits may duplicate the class): exact name plus valid data. */
export function isWorktreeSessionTeardownRefusal(
  error: unknown
): error is WorktreeSessionTeardownRefusal {
  return (
    error instanceof Error &&
    error.name === WORKTREE_SESSION_TEARDOWN_REFUSAL_NAME &&
    parseWorktreeSessionTeardownRefusalData(readUnknownField(error, 'data')) !== null
  )
}

/** Renderer reader: provenance comes only from the error revived from the IPC tagged reply, or from a
 *  FAILED envelope whose code is exactly 'runtime_error'. Never message text, `cause`, or success envelopes. */
export function readWorktreeSessionTeardownRefusal(
  error: unknown,
  requestedWorktreeId: string
): WorktreeSessionTeardownRefusalData | null {
  let data: WorktreeSessionTeardownRefusalData | null = null
  if (error instanceof WorktreeSessionTeardownRefusal) {
    data = parseWorktreeSessionTeardownRefusalData(error.data)
  } else if (error instanceof Error) {
    const response = readUnknownField(error, 'response')
    if (readUnknownField(response, 'ok') === false) {
      const failure = readUnknownField(response, 'error')
      if (readUnknownField(failure, 'code') === 'runtime_error') {
        data = parseWorktreeSessionTeardownRefusalData(readUnknownField(failure, 'data'))
      }
    }
  }
  return data && worktreeIdsEqual(data.worktreeId, requestedWorktreeId) ? data : null
}

// Electron IPC forwards only error.toString(); the refusal crosses as a tagged reply instead.
export type WorktreeSessionTeardownRefusalReply = {
  worktreeSessionTeardownRefusal: { message: string; data: WorktreeSessionTeardownRefusalData }
}

export function toWorktreeRemovalIpcReply<T>(
  removal: Promise<T>
): Promise<T | WorktreeSessionTeardownRefusalReply> {
  return removal.catch((error: unknown) => {
    if (isWorktreeSessionTeardownRefusal(error)) {
      return { worktreeSessionTeardownRefusal: { message: error.message, data: error.data } }
    }
    throw error
  })
}

// Only the tag's presence is claimed; its payload is validated before it becomes provenance.
function isTaggedRefusalReply(
  reply: unknown
): reply is { worktreeSessionTeardownRefusal: unknown } {
  return typeof reply === 'object' && reply !== null && 'worktreeSessionTeardownRefusal' in reply
}

export function fromWorktreeRemovalIpcReply<T>(reply: T | WorktreeSessionTeardownRefusalReply): T {
  if (isTaggedRefusalReply(reply)) {
    const tagged = reply.worktreeSessionTeardownRefusal
    const message = readUnknownField(tagged, 'message')
    const data = parseWorktreeSessionTeardownRefusalData(readUnknownField(tagged, 'data'))
    if (data && typeof message === 'string') {
      throw new WorktreeSessionTeardownRefusal(message, data)
    }
    // A malformed tag must never read as a successful removal; the existing untyped refusal text grants no waiver.
    throw new Error(RUNNING_AGENT_SESSION_REMOVAL_PREFIX)
  }
  return reply
}

// `withNestedPreservedBranches` appends this, then `<name>, <name>.`, to a parent failure.
export const NESTED_PRESERVED_BRANCHES_SUFFIX_LEAD = ' Branches kept after nested deletions: '

/** Exactly the emitted branch list: names joined by ', ', each a valid local branch, then one final period. */
export function isNestedPreservedBranchesTail(tail: string): boolean {
  if (!tail.endsWith('.')) {
    return false
  }
  const names = tail.slice(0, -1).split(', ')
  return names.every((name) => name.length > 0 && isSafeGitRefName(`refs/heads/${name}`))
}

/** The parent-failure message carries the nested preserved-branch suffix as its exact tail. */
export function hasNestedPreservedBranchesSuffix(message: string): boolean {
  const index = message.lastIndexOf(NESTED_PRESERVED_BRANCHES_SUFFIX_LEAD)
  return (
    index > 0 &&
    isNestedPreservedBranchesTail(
      message.slice(index + NESTED_PRESERVED_BRANCHES_SUFFIX_LEAD.length)
    )
  )
}

/** Raw own refusal vs a host-listed error: equal, or the listing plus exactly the preserved-branch suffix.
 *  Byte-identical text in a string-only listing is a known limit; it only keeps a verdict already validated. */
export function echoesOwnRefusal(rawOwn: string, listed: string): boolean {
  if (listed.length === 0) {
    return false
  }
  if (rawOwn === listed) {
    return true
  }
  return (
    listed.endsWith(WORKTREE_TEARDOWN_FORCE_HINT) &&
    rawOwn.startsWith(listed + NESTED_PRESERVED_BRANCHES_SUFFIX_LEAD) &&
    isNestedPreservedBranchesTail(
      rawOwn.slice(listed.length + NESTED_PRESERVED_BRANCHES_SUFFIX_LEAD.length)
    )
  )
}
