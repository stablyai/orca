import type { Repo } from '../../repository/repo-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import { isDefaultBranchWorkspace } from '../../worktree/visibility/workspace-kinds'
import type { WorktreeGroupBy } from '../row-types'

export function getEmptyProjectPlaceholderRepoIds(args: {
  groupBy: WorktreeGroupBy
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  filterRepoIds: readonly string[]
  /** Over every loaded repo row: a filter id with no listed copy is ignored, as the row filter does. */
  hiddenProjects: HiddenProjects
  /** Repos whose checkout a VM create in progress has not adopted; its pending row stands for them. */
  pendingVmRepoIds?: ReadonlySet<string>
  hideDefaultBranchWorkspace: boolean
}): Set<string> {
  if (args.groupBy !== 'repo') {
    return new Set()
  }

  const listedFilterIds = withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
  const filterSet = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  let visibleRepoIds: Set<string> | undefined
  const placeholderRepoIds = new Set<string>()
  for (let i = 0; i < args.repos.length; i += 1) {
    const repo = args.repos[i]
    if (
      (filterSet && !filterSet.has(repo.id)) ||
      args.pendingVmRepoIds?.has(repo.id) ||
      isRepoHiddenFromProjects(repo)
    ) {
      continue
    }
    const repoWorktrees = args.worktreesByRepo[repo.id]
    if (!repoWorktrees || repoWorktrees.length === 0) {
      placeholderRepoIds.add(repo.id)
      continue
    }
    // Project Group membership (#8865) and a project whose only rows are default branches keep the "+" header.
    if (
      repo.projectGroupId != null ||
      (args.hideDefaultBranchWorkspace &&
        repoWorktrees.every((worktree) => isDefaultBranchWorkspace(worktree, repo)))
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
