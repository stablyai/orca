// Compare in Git's path spelling; a POSIX backslash is part of a name.
function createTrackedPathSpecMatcher(
  trackedPaths: readonly string[],
  toGitPath: (filePath: string) => string
): (filePath: string) => boolean {
  return (filePath) => {
    // Untracked directory selections can end in '/'; `git ls-files` paths never do.
    const gitPath = toGitPath(filePath).replace(/\/+$/, '')
    const descendantPrefix = `${gitPath}/`
    return trackedPaths.some(
      (trackedPath) => trackedPath === gitPath || trackedPath.startsWith(descendantPrefix)
    )
  }
}

export function partitionTrackedPathSpecs(
  filePaths: readonly string[],
  trackedPathSpecs: readonly string[],
  toGitPath: (filePath: string) => string
): { trackedPaths: string[]; untrackedPaths: string[] } {
  const isTracked = createTrackedPathSpecMatcher(trackedPathSpecs, toGitPath)
  const trackedPaths: string[] = []
  const untrackedPaths: string[] = []
  // Keep original spellings, duplicates and order: these arrays select restore versus clean.
  for (const filePath of filePaths) {
    ;(isTracked(filePath) ? trackedPaths : untrackedPaths).push(filePath)
  }
  return { trackedPaths, untrackedPaths }
}
