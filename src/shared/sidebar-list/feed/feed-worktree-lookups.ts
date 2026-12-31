import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'
import { isWorktreeHidden } from '#shared/worktree/visibility/hidden-worktrees'

/** The feed's workspaces by id, by host identity (lineage ancestors: neither archived nor hidden) and
 *  by project, in one pass. */
export function indexFeedWorktrees(worktrees: readonly Worktree[]) {
  const worktreeMap = new Map<string, Worktree>()
  const ancestorByIdentity = new Map<string, Worktree>()
  const worktreesByRepo: Record<string, Worktree[]> = {}
  for (const worktree of worktrees) {
    if (!worktreeMap.has(worktree.id)) {
      worktreeMap.set(worktree.id, worktree)
    }
    if (!worktree.isArchived && !isWorktreeHidden(worktree)) {
      ancestorByIdentity.set(getWorktreeHostIdentity(worktree), worktree)
    }
    const repoWorktrees = worktreesByRepo[worktree.repoId]
    if (repoWorktrees) {
      repoWorktrees.push(worktree)
    } else {
      worktreesByRepo[worktree.repoId] = [worktree]
    }
  }
  return { worktreeMap, ancestorByIdentity, worktreesByRepo }
}
