import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import type { Worktree } from '../../worktree/types'

/** Where the workspace lived before a folder move or rename, from its same-repo prior ids. */
export function aiVaultPriorWorktreePaths(
  worktree: Pick<Worktree, 'repoId' | 'priorWorktreeIds'>
): string[] {
  return (worktree.priorWorktreeIds ?? []).flatMap((priorWorktreeId) => {
    const parsed = splitWorktreeIdForFilesystem(priorWorktreeId)
    return parsed &&
      parsed.repoId === worktree.repoId &&
      isRuntimePathAbsolute(parsed.worktreePath.trim())
      ? [parsed.worktreePath]
      : []
  })
}
