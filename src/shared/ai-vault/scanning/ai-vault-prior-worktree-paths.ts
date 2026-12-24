import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import type { Worktree } from '../../worktree/types'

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
