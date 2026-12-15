/** Declared access determines main’s checks; absent means the path must lie in a recognized project root. */
export type LocalFileAccess =
  /** A single file the user named (gesture or persisted tab): read in place, regular files only. */
  | { kind: 'user-file' }
  /** A resource a document's content references (images): limited to that document's roots or folder. */
  | { kind: 'document-resource'; documentPath: string }
  /** An image a chat transcript or composer shows: any local image file; a network share only inside a project. */
  | { kind: 'chat-image' }
  /** A document the user opened: renaming it to any path, or adding files in its own folder. */
  | { kind: 'document-folder'; documentPath: string }
  /** A folder listed through a symlink inside a project that leads out of it; listing only. */
  | { kind: 'project-folder-link' }

export type LocalPathExistsRequest = {
  filePath: string
  connectionId?: string
  access?: LocalFileAccess
  /** Automatic preview requires an existing regular file inside this workspace's real root. */
  withinWorktree?: string
}

/** Main's refusal of a request that resolves outside every root it may serve. */
export const PATH_OUTSIDE_ALLOWED_DIRECTORIES =
  'Access denied: path resolves outside allowed directories'

// IPC preserves error messages without their classes.
export function isPathOutsideAllowedDirectoriesError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(PATH_OUTSIDE_ALLOWED_DIRECTORIES)
}

export const UNC_HOST_NOT_ALLOWED_PREFIX = 'Access denied: UNC network share host not approved:'

export function formatUncHostNotAllowedMessage(host: string): string {
  return `${UNC_HOST_NOT_ALLOWED_PREFIX} ${host}`
}

export function parseUncHostNotAllowedError(error: unknown): string | null {
  if (!(error instanceof Error)) {
    return null
  }
  const index = error.message.indexOf(UNC_HOST_NOT_ALLOWED_PREFIX)
  if (index === -1) {
    return null
  }
  const host = error.message.slice(index + UNC_HOST_NOT_ALLOWED_PREFIX.length).trim()
  return host || null
}

export const UNC_HOST_ACCESS_CANCELLED_PREFIX = 'Cancelled opening network share '

export class UncHostAccessCancelledError extends Error {
  constructor(host: string) {
    super(`${UNC_HOST_ACCESS_CANCELLED_PREFIX}${host}`)
    this.name = 'UncHostAccessCancelledError'
  }
}

export function isUncHostAccessCancelledMessage(message: string): boolean {
  return message.includes(UNC_HOST_ACCESS_CANCELLED_PREFIX)
}

export function isUncHostAccessCancelledError(error: unknown): boolean {
  return (
    error instanceof UncHostAccessCancelledError ||
    (error instanceof Error &&
      (error.name === 'UncHostAccessCancelledError' ||
        isUncHostAccessCancelledMessage(error.message)))
  )
}
