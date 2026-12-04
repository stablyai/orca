import type { WorkspaceSortBy } from '../../workspace-view/workspace-row-sort'

/** Global settings for sidebar project pins. */
export type ProjectPinSettings = {
  /** Treat each project's default-branch workspace as pinned to the top of its project. */
  pinDefaultBranchToProject?: boolean
}

type SectionOrderRow = { isMainWorktree?: boolean; isPinnedInProject?: boolean }

export function isPinnedToProject(row: SectionOrderRow, pinDefaultBranch: boolean): boolean {
  return row.isPinnedInProject === true || (pinDefaultBranch && row.isMainWorktree === true)
}

function sectionRank(row: SectionOrderRow, sortBy: WorkspaceSortBy, pinDefaultBranch: boolean) {
  if (isPinnedToProject(row, pinDefaultBranch)) {
    return row.isMainWorktree ? 0 : 1
  }
  return row.isMainWorktree && sortBy !== 'manual' ? 2 : 3
}

/** A pinned default branch leads, then other project-pinned rows, then the default branch outside
 * Manual sort, then the rest; each keeps its sorted order. */
export function orderProjectSection<T extends SectionOrderRow>(
  worktrees: readonly T[],
  sortBy: WorkspaceSortBy,
  pinDefaultBranch: boolean
): T[] {
  return [...worktrees].sort(
    (a, b) => sectionRank(a, sortBy, pinDefaultBranch) - sectionRank(b, sortBy, pinDefaultBranch)
  )
}
