import { shouldExcludeQuickOpenRelPath, shouldIncludeQuickOpenPath } from './quick-open-filter'
import { composeQuickOpenText, NON_ASCII } from './quick-open-path-search'
import { quickOpenRecentCandidateSet } from './quick-open-recent-candidates'

export function quickOpenCandidateMatcher(
  candidates: Iterable<string>,
  { foldsUnicodeSpellings }: { foldsUnicodeSpellings: boolean }
): (path: string) => boolean {
  const exact = new Set(candidates)
  const composed = new Set<string>()
  if (foldsUnicodeSpellings) {
    for (const path of exact) {
      if (NON_ASCII.test(path)) {
        composed.add(path.normalize('NFC'))
      }
    }
  }
  if (composed.size === 0) {
    return (path) => exact.has(path)
  }
  return (path) => exact.has(path) || composed.has(composeQuickOpenText(path))
}

export function quickOpenListingPathFilter(
  excluded: readonly string[],
  candidatePaths?: readonly string[]
): (path: string) => boolean {
  const isCandidate =
    candidatePaths === undefined
      ? undefined
      : quickOpenCandidateMatcher(quickOpenRecentCandidateSet(candidatePaths), {
          foldsUnicodeSpellings: process.platform === 'darwin'
        })
  return (path) =>
    (!isCandidate || isCandidate(path)) &&
    shouldIncludeQuickOpenPath(path) &&
    !shouldExcludeQuickOpenRelPath(path, excluded)
}
