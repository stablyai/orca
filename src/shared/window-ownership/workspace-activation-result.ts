export const OWNERSHIP_ACTIVATE_WORKTREE_RESULT_CHANNEL = 'ownership:activateWorktreeResult'

export type WorkspaceActivationFailureReason =
  | 'workspace-missing'
  | 'path-blocked'
  | 'owned-by-other-window'
  | 'unavailable'

export type WorkspaceActivationReply =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: WorkspaceActivationFailureReason }

export type WorkspaceActivationReplyMessage = {
  readonly requestId: string
  readonly result: WorkspaceActivationReply
}

export type OwnershipSelectResult = {
  readonly ok: boolean
  readonly reason?: WorkspaceActivationFailureReason
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFailureReason(raw: unknown): WorkspaceActivationFailureReason {
  if (raw === 'workspace-missing') {
    return 'workspace-missing'
  }
  if (raw === 'path-blocked') {
    return 'path-blocked'
  }
  if (raw === 'owned-by-other-window') {
    return 'owned-by-other-window'
  }
  return 'unavailable'
}

export function parseWorkspaceActivationReplyMessage(
  raw: unknown
): WorkspaceActivationReplyMessage | null {
  if (!isPlainObject(raw) || typeof raw.requestId !== 'string' || raw.requestId.length === 0) {
    return null
  }
  if (!isPlainObject(raw.result)) {
    return null
  }
  if (raw.result.ok === true) {
    return { requestId: raw.requestId, result: { ok: true } }
  }
  if (raw.result.ok === false) {
    return {
      requestId: raw.requestId,
      result: { ok: false, reason: parseFailureReason(raw.result.reason) }
    }
  }
  return null
}
