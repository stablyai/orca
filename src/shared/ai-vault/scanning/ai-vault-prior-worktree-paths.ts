import { stripWin32LongPathPrefix } from '../../file-access/windows-path-access'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../../file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import type { Worktree } from '../../worktree/types'

export function sessionHistoryPathKey(path: string): string {
  return normalizeRuntimePathForComparison(stripWin32LongPathPrefix(path))
}

/** An explicit link covers a subtree. A new owner anywhere below it makes that link ambiguous. */
export function historyPathClaimed(
  roots: ReadonlySet<string>,
  path: string,
  explicit = true
): boolean {
  const key = sessionHistoryPathKey(path)
  if (roots.has(key)) {
    return true
  }
  if (explicit) {
    const prefix = `${key}/`
    for (const root of roots) {
      if (root.startsWith(prefix)) {
        return true
      }
    }
  }
  return false
}

/** Both real workspace moves and explicit history links can identify older transcripts. */
export function aiVaultPriorWorktreePaths(
  worktree: Pick<Worktree, 'repoId' | 'priorWorktreeIds' | 'linkedSessionPaths'>
): string[] {
  const paths = (worktree.priorWorktreeIds ?? []).flatMap((priorWorktreeId) => {
    const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
    return parsed &&
      parsed.repoId === worktree.repoId &&
      isRuntimePathAbsolute(parsed.worktreePath.trim())
      ? [parsed.worktreePath]
      : []
  })
  for (const path of worktree.linkedSessionPaths ?? []) {
    if (isRuntimePathAbsolute(path)) {
      paths.push(path)
    }
  }
  return paths
}
