import { createHostScopedRepoOf } from './host-scoped-repo'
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
  /** Over every loaded repo row: a filter id with no listed copy is ignored, as the row filter does. */
  hiddenProjects: HiddenProjects
  /** Repos whose checkout a VM create in progress has not adopted; its pending row stands for them. */
  pendingVmRepoIds?: ReadonlySet<string>
}): Set<string> {
  if (args.groupBy !== 'repo') {
    return new Set()
  }

  const listedFilterIds = withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
  const filterSet = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  let visibleRepoIds: Set<string> | undefined
  const placeholderRepoIds = new Set<string>()
  const byId = new Map(args.repos.map((repo) => [repo.id, repo]))
  const repoOf = byId.size < args.repos.length ? createHostScopedRepoOf(args.repos, byId) : null
  const visibleOwners = repoOf ? new Set(args.visibleWorktrees.map(repoOf)) : null
  const occupied = new Map<string, Set<Repo | undefined>>()
  for (let i = 0; i < args.repos.length; i += 1) {
    const repo = args.repos[i]
    if (
      (filterSet && !filterSet.has(repo.id)) ||
      args.pendingVmRepoIds?.has(repo.id) ||
      isRepoHiddenFromProjects(repo)
    ) {
      continue
    }
    const hasNoWorktrees = (args.worktreesByRepo[repo.id]?.length ?? 0) === 0
    if (repoOf && !hasNoWorktrees) {
      let owners = occupied.get(repo.id)
      if (!owners) {
        owners = new Set(args.worktreesByRepo[repo.id]?.map(repoOf))
        occupied.set(repo.id, owners)
      }
      if (!owners.has(repo)) {
        placeholderRepoIds.add(repo.id)
      }
    }
    if (hasNoWorktrees) {
      placeholderRepoIds.add(repo.id)
      continue
    }
    // Workspace filters must not change persisted Project Group membership (#8865).
    if (repo.projectGroupId != null) {
      if (!visibleRepoIds) {
        visibleRepoIds = new Set<string>()
        for (let j = 0; j < args.visibleWorktrees.length; j += 1) {
          visibleRepoIds.add(args.visibleWorktrees[j].repoId)
        }
      }
      if (visibleOwners ? !visibleOwners.has(repo) : !visibleRepoIds.has(repo.id)) {
        placeholderRepoIds.add(repo.id)
      }
    }
  }
  return placeholderRepoIds
}
