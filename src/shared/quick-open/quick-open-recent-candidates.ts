import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'
import { isClipboardTextByteLengthOverLimit } from '../clipboard/clipboard-text'
import { composeQuickOpenText, NON_ASCII } from './quick-open-path-search'

export const QUICK_OPEN_RECENT_CANDIDATE_LIMIT = 100
const MAX_CANDIDATE_BYTES = 64 * 1024

export function quickOpenRecentCandidateSet(paths: readonly string[]): ReadonlySet<string> {
  if (paths.length > QUICK_OPEN_RECENT_CANDIDATE_LIMIT) {
    throw new Error('Too many Quick Open recent candidates.')
  }
  const candidates = new Set<string>()
  for (const path of paths) {
    if (isClipboardTextByteLengthOverLimit(path, MAX_CANDIDATE_BYTES)) {
      throw new Error('Quick Open recent candidate path is too large.')
    }
    if (
      !path ||
      path.includes('\0') ||
      path.startsWith('/') ||
      isWindowsAbsolutePathLike(path) ||
      path.split('/').includes('..')
    ) {
      continue
    }
    candidates.add(path)
  }
  return candidates
}

/** Matches exact recent candidates first, optionally falling back to NFC composition for non-ASCII paths. */
export function quickOpenRecentCandidateMatcher(
  paths: readonly string[],
  matchComposed = true
): (path: string) => boolean {
  const exact = quickOpenRecentCandidateSet(paths)
  if (!matchComposed) {
    return (path) => exact.has(path)
  }
  let composed: Set<string> | undefined
  for (const path of exact) {
    if (NON_ASCII.test(path)) {
      ;(composed ??= new Set()).add(composeQuickOpenText(path))
    }
  }
  if (!composed) {
    return (path) => exact.has(path)
  }
  return (path) =>
    exact.has(path) || (NON_ASCII.test(path) && composed.has(composeQuickOpenText(path)))
}
