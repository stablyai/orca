const MISSING_WORKING_DIRECTORY_PREFIX = 'Working directory "'
const DOES_NOT_EXIST_MARKER = '" does not exist.'
const NOT_A_DIRECTORY_MARKER = '" is not a directory.'

/** Returns the missing folder path when an error matches the local/daemon missing-cwd contract. */
export function extractMissingWorkingDirectoryPath(error: string): string | null {
  for (const rawLine of error.split('\n')) {
    const start = rawLine.indexOf(MISSING_WORKING_DIRECTORY_PREFIX)
    if (start === -1) {
      continue
    }
    const rest = rawLine.slice(start + MISSING_WORKING_DIRECTORY_PREFIX.length)
    const end = rest.indexOf(DOES_NOT_EXIST_MARKER)
    if (end > 0) {
      return rest.slice(0, end)
    }
  }
  return null
}

/** True when an error reports a missing folder or non-directory cwd, including IPC-wrapped lines. */
export function isMissingWorkingDirectoryMessage(error: string): boolean {
  return error.split('\n').some((rawLine) => {
    const start = rawLine.indexOf(MISSING_WORKING_DIRECTORY_PREFIX)
    if (start === -1) {
      return false
    }
    const rest = rawLine.slice(start + MISSING_WORKING_DIRECTORY_PREFIX.length)
    return rest.includes(DOES_NOT_EXIST_MARKER) || rest.endsWith(NOT_A_DIRECTORY_MARKER)
  })
}

/** True when all non-empty lines of an error only report a missing or unmounted working directory. */
export function isMissingWorkingDirectoryOnlyError(error: string): boolean {
  const lines = error
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  return lines.length > 0 && lines.every((line) => extractMissingWorkingDirectoryPath(line) !== null)
}
