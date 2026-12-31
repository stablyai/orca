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
  /** False for text no save carries, such as an edited diff, or one that was not stored. */
  inSession: boolean
  /** Its text is saved for another host, not in this computer's session. */
  onHost?: true
  /** Set when the window's saves no longer reach this computer's session: what it must still hold. */
  text?: string
  /** With an edited combined diff, whose tab may be closed. */
  workspaceName?: string
}

export type WslMoveWindowSave = {
  saved: boolean
  /** Every file with unsaved text, of any project: a reload takes the whole page. */
  unsavedFiles: WslMoveUnsavedFile[]
}

export type WslMoveTypingLockResponse = WslMoveWindowSave & { requestId: string }
