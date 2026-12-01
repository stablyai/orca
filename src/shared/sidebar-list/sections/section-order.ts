import type { WorkspaceSortBy } from '../../workspace-view/workspace-row-sort'

type SectionOrderRow = { isMainWorktree?: boolean; isPinnedInProject?: boolean }

export function isPinnedToProject(row: SectionOrderRow, pinDefaultBranch: boolean): boolean {
  return row.isPinnedInProject === true || (pinDefaultBranch && row.isMainWorktree === true)
}

/** Project-pinned rows lead, then the default branch outside Manual sort, then the rest; each keeps its sorted order. */
export function orderProjectSection<T extends SectionOrderRow>(
  worktrees: readonly T[],
  sortBy: WorkspaceSortBy,
  pinDefaultBranch: boolean
): T[] {
  const rank = (worktree: T) =>
    isPinnedToProject(worktree, pinDefaultBranch)
      ? 0
      : worktree.isMainWorktree && sortBy !== 'manual'
        ? 1
        : 2
  return [...worktrees].sort((a, b) => rank(a) - rank(b))
}
