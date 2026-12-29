import type { GitDiffResult } from './git-diff-compare-types'

/** Older clients would let a symlink's target path be edited and saved into the file it points to; binary is read-only to them. */
export function toRemoteGitDiffReply(result: GitDiffResult): GitDiffResult {
  return result.kind === 'text' && result.modifiedIsSymlink
    ? {
        kind: 'binary',
        originalContent: '',
        modifiedContent: '',
        originalIsBinary: true,
        modifiedIsBinary: true,
        symlinkDiff: result
      }
    : result
}

export function fromRemoteGitDiffReply(result: GitDiffResult): GitDiffResult {
  return result.kind === 'binary' && result.symlinkDiff ? result.symlinkDiff : result
}
