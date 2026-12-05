const MAX_FOLDER_PATH_LENGTH = 4096

/** `.` and `..` segments pass a string-prefix containment check while naming a folder outside it. */
export function hasDotPathSegment(path: string): boolean {
  return path.split(/[\\/]+/).some((segment) => segment === '.' || segment === '..')
}

export function normalizeAgentTaskGroupFolderPath(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const path = value.trim()
  return path.length > 0 && path.length <= MAX_FOLDER_PATH_LENGTH && !hasDotPathSegment(path)
    ? path
    : null
}
