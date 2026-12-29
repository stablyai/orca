import type { Repo } from '../../repository/repo-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import type { WorktreeGroupBy } from '../row-types'

export function getEmptyProjectPlaceholderRepoIds(args: {
  groupBy: WorktreeGroupBy
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  filterRepoIds: readonly string[]
  statusFilteredRepoIds?: ReadonlySet<string>
  /** Scoped planners only keep a header to let the user undo a status filter. */
  statusOnly?: boolean
  sweepsSleepingMainWorktrees: boolean
  /** Over every loaded repo row: a filter id with no listed copy is ignored, as the row filter does. */
  hiddenProjects: HiddenProjects
  /** Repos whose checkout a VM create in progress has not adopted; its pending row stands for them. */
  pendingVmRepoIds?: ReadonlySet<string>
}): Set<string> {
  if (args.groupBy !== 'repo' || (args.statusOnly && !args.statusFilteredRepoIds?.size)) {
    return new Set()
  }

  const listedFilterIds = withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
  const filterSet = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  let visibleRepoIds: Set<string> | undefined
  const placeholderRepoIds = new Set<string>()
  for (let i = 0; i < args.repos.length; i += 1) {
    const repo = args.repos[i]
    const statusFiltered = args.statusFilteredRepoIds?.has(repo.id)
    if (
      (args.statusOnly && !statusFiltered) ||
      (filterSet && !filterSet.has(repo.id)) ||
      args.pendingVmRepoIds?.has(repo.id) ||
      isRepoHiddenFromProjects(repo)
    ) {
      continue
    }
    const repoWorktrees = args.worktreesByRepo[repo.id] ?? []
    // Pinned rows can leave the project after filtering. Keep its filter menu reachable.
    if (statusFiltered || repoWorktrees.length === 0) {
      placeholderRepoIds.add(repo.id)
      continue
    }
    // Workspace filters must not change persisted Project Group membership (#8865). An unused bare
    // store has no row, so the header stands in unless the filters would hide that row (#16553).
    if (
      repo.projectGroupId != null ||
      (!args.sweepsSleepingMainWorktrees && repoWorktrees.some((worktree) => worktree.isBare))
    ) {
      if (!visibleRepoIds) {
        visibleRepoIds = new Set<string>()
        for (let j = 0; j < args.visibleWorktrees.length; j += 1) {
          visibleRepoIds.add(args.visibleWorktrees[j].repoId)
        }
      }
      if (!visibleRepoIds.has(repo.id)) {
        placeholderRepoIds.add(repo.id)
      }
    }
  }
  return placeholderRepoIds
}
