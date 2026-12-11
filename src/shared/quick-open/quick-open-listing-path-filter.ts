import { shouldExcludeQuickOpenRelPath, shouldIncludeQuickOpenPath } from './quick-open-filter'
import { quickOpenRecentCandidateMatcher } from './quick-open-recent-candidates'

export function quickOpenListingPathFilter(
  excluded: readonly string[],
  candidatePaths?: readonly string[]
): (path: string) => boolean {
  const matchesCandidate =
    candidatePaths === undefined ? undefined : quickOpenRecentCandidateMatcher(candidatePaths)
  return (path) =>
    shouldIncludeQuickOpenPath(path) &&
    !shouldExcludeQuickOpenRelPath(path, excluded) &&
    (!matchesCandidate || matchesCandidate(path))
}
