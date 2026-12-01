import type { WorkspaceSortBy } from '../../workspace-view/workspace-row-sort'

type SectionOrderRow = { isMainWorktree?: boolean; isPinnedInProject?: boolean }

export function orderMainWorktreeFirst<T extends SectionOrderRow>(
  worktrees: T[],
  sortBy: WorkspaceSortBy
): T[] {
  if (sortBy === 'manual') {
    return worktrees
  }
  const mainWorktrees = worktrees.filter((worktree) => worktree.isMainWorktree)
  if (mainWorktrees.length === 0) {
    return worktrees
  }
  // Keep canonical workspaces first for repo-scanned project groups despite dynamic child ranking.
  return [...mainWorktrees, ...worktrees.filter((worktree) => !worktree.isMainWorktree)]
}

/** Project-pinned rows lead their section in every sort, keeping their sorted order among themselves. */
export function orderProjectPinnedFirst<T extends SectionOrderRow>(worktrees: T[]): T[] {
  if (!worktrees.some((worktree) => worktree.isPinnedInProject)) {
    return worktrees
  }
  return [
    ...worktrees.filter((worktree) => worktree.isPinnedInProject),
    ...worktrees.filter((worktree) => !worktree.isPinnedInProject)
  ]
}
