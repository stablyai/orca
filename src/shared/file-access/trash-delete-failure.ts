export const TRASH_DELETE_FAILED_MESSAGE = 'Failed to move item to the Trash'

/** Still a failed Trash move to a reader that doesn't know it, so it asks before deleting for good. */
export const WSL_DELETE_UNCONFIRMED_MESSAGE = `${TRASH_DELETE_FAILED_MESSAGE}: WSL has no Recycle Bin`

// Electron IPC prefixes remote errors, so match by substring.
export function isTrashDeleteFailure(error: unknown): boolean {
  return error instanceof Error && error.message.includes(TRASH_DELETE_FAILED_MESSAGE)
}

export function isWslDeleteUnconfirmed(error: unknown): boolean {
  return error instanceof Error && error.message.includes(WSL_DELETE_UNCONFIRMED_MESSAGE)
}
