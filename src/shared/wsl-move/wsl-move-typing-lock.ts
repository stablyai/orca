/** Main asks a window to take no more input and save, right before a move replaces its page. */
export const WSL_MOVE_TYPING_LOCK_CHANNEL = 'ui:wslMoveTypingLock'
export const WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL = 'ui:wslMoveTypingLockResponse'

export type WslMoveTypingLockRequest = { phase: 'lock'; requestId: string } | { phase: 'unlock' }

export type WslMoveUnsavedFile = {
  worktreeId: string
  /** `editorFileKey` of the file. */
  fileKey: string
  path: string
  /** False for text no session save carries, such as an edited diff. */
  inSession: boolean
}

export type WslMoveWindowSave = {
  saved: boolean
  /** This computer's files with unsaved text, and any whose text the save left out. */
  unsavedFiles: WslMoveUnsavedFile[]
}

export type WslMoveTypingLockResponse = WslMoveWindowSave & { requestId: string }
