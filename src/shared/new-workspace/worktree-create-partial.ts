export const WORKTREE_CREATE_PARTIAL_CODE = 'worktree_create_partial'

export type WorktreeCreatePartialData = {
  reason: 'git_timeout'
  worktreeId: string
  timeoutMs: number
}

/** Git stopped after the create could have left a checkout or branch; its identity is actionable. */
export class WorktreeCreatePartialError extends Error {
  readonly code = WORKTREE_CREATE_PARTIAL_CODE
  readonly data: WorktreeCreatePartialData

  constructor(worktreeId: string, timeoutMs: number, options?: ErrorOptions) {
    super(`git timed out after ${timeoutMs}ms while creating ${worktreeId}`, options)
    this.name = 'WorktreeCreatePartialError'
    this.data = { reason: 'git_timeout', worktreeId, timeoutMs }
  }
}

export function findWorktreeCreatePartialError(error: unknown): WorktreeCreatePartialError | null {
  let current: unknown = error
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof WorktreeCreatePartialError) {
      return current
    }
    current = current.cause
  }
  return null
}

export function parseWorktreeCreatePartialData(data: unknown): WorktreeCreatePartialData | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const reason = 'reason' in data ? data.reason : undefined
  const worktreeId = 'worktreeId' in data ? data.worktreeId : undefined
  const timeoutMs = 'timeoutMs' in data ? data.timeoutMs : undefined
  return reason === 'git_timeout' &&
    typeof worktreeId === 'string' &&
    worktreeId.length > 0 &&
    typeof timeoutMs === 'number' &&
    Number.isFinite(timeoutMs) &&
    timeoutMs > 0
    ? {
        reason,
        worktreeId,
        timeoutMs
      }
    : null
}
