import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** Main asks a window to take no more input and save, right before a move replaces its page. */
export const WSL_MOVE_TYPING_LOCK_CHANNEL = 'ui:wslMoveTypingLock'
export const WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL = 'ui:wslMoveTypingLockResponse'

/**
 * `give-back`: projects return from a replaced distro's host, to move again. `late-rewrite`: a
 * committed move's desktop steps, tried again. Both can wait.
 */
export type WslMoveTypingLockReason = 'move' | 'give-back' | 'late-rewrite'

/** `check` answers with the unsaved files as they are: no lock, no save. */
export type WslMoveTypingLockRequest =
  | { phase: 'lock'; requestId: string; reason: WslMoveTypingLockReason }
  | { phase: 'check'; requestId: string; reason: WslMoveTypingLockReason }
  | { phase: 'unlock' }

export type WslMoveUnsavedFile = {
  worktreeId: string
  /** `editorFileKey` of the file. */
  fileKey: string
  path: string
  /** False for text no session save carries, such as an edited diff. */
  inSession: boolean
  /** Its text now, which main must hold before a reload; absent in a `check` for what a lock saves. */
  text?: string
  /** With `text`: the host whose session main keeps it in; absent for this computer's. */
  hostId?: ExecutionHostId
  /** With an edited combined diff, whose tab may be closed. */
  workspaceName?: string
}

export type WslMoveWindowSave = {
  saved: boolean
  /** Every file with unsaved text, of any project: a reload takes the whole page. */
  unsavedFiles: WslMoveUnsavedFile[]
}

export type WslMoveTypingLockResponse = WslMoveWindowSave & { requestId: string }
