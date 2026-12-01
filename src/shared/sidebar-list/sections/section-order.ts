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

export function isPinnedToProject(row: SectionOrderRow, pinDefaultBranch: boolean): boolean {
  return row.isPinnedInProject === true || (pinDefaultBranch && row.isMainWorktree === true)
}

/** Project-pinned rows lead their section in every sort, keeping their sorted order among themselves. */
export function orderProjectPinnedFirst<T extends SectionOrderRow>(
  worktrees: T[],
  pinDefaultBranch: boolean
): T[] {
  const pinned = worktrees.filter((worktree) => isPinnedToProject(worktree, pinDefaultBranch))
  if (pinned.length === 0) {
    return worktrees
  }
  return [
    ...pinned,
    ...worktrees.filter((worktree) => !isPinnedToProject(worktree, pinDefaultBranch))
  ]
}
