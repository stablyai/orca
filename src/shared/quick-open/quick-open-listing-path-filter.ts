import { shouldExcludeQuickOpenRelPath, shouldIncludeQuickOpenPath } from './quick-open-filter'
import { quickOpenRecentCandidateMatcher } from './quick-open-recent-candidates'

export function quickOpenListingPathFilter(
  excluded: readonly string[],
  candidatePaths?: readonly string[],
  hostPlatform: NodeJS.Platform | undefined = typeof process === 'undefined'
    ? undefined
    : process.platform
): (path: string) => boolean {
  // Only macOS folds NFC/NFD into one directory entry; other hosts keep exact matching so twin spellings cannot consume candidate slots.
  const matchesCandidate =
    candidatePaths === undefined
      ? undefined
      : quickOpenRecentCandidateMatcher(candidatePaths, hostPlatform === 'darwin')
  return (path) =>
    shouldIncludeQuickOpenPath(path) &&
    !shouldExcludeQuickOpenRelPath(path, excluded) &&
    (!matchesCandidate || matchesCandidate(path))
}
