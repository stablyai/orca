import { createHostScopedRepoOf } from './host-scoped-repo'
import type { Repo } from '../../repository/repo-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import type { WorktreeGroupBy } from '../row-types'

// Section planning first groups by ID, then splits rows with different placements.
class PlaceholderIds extends Set<string> {
  readonly owners = new Set<Repo>()

  include(repo: Repo): void {
    this.add(repo.id)
    this.owners.add(repo)
  }
}

export function needsProjectPlaceholder(ids: ReadonlySet<string>, repo: Repo): boolean {
  return ids instanceof PlaceholderIds ? ids.owners.has(repo) : ids.has(repo.id)
}

export function getEmptyProjectPlaceholderRepoIds(args: {
  groupBy: WorktreeGroupBy
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  filterRepoIds: readonly string[]
  sweepsSleepingMainWorktrees: boolean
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
  const byId = new Map(args.repos.map((repo) => [repo.id, repo]))
  const repoOf = byId.size < args.repos.length ? createHostScopedRepoOf(args.repos, byId) : null
  const placeholderRepoIds = repoOf ? new PlaceholderIds() : new Set<string>()
  function include(repo: Repo): void {
    if (placeholderRepoIds instanceof PlaceholderIds) {
      placeholderRepoIds.include(repo)
    } else {
      placeholderRepoIds.add(repo.id)
    }
  }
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
    const repoWorktrees = args.worktreesByRepo[repo.id] ?? []
    const hasNoWorktrees = repoWorktrees.length === 0
    if (repoOf && !hasNoWorktrees) {
      let owners = occupied.get(repo.id)
      if (!owners) {
        owners = new Set(repoWorktrees.map(repoOf))
        occupied.set(repo.id, owners)
      }
      if (!owners.has(repo)) {
        include(repo)
      }
    }
    if (hasNoWorktrees) {
      include(repo)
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
      if (visibleOwners ? !visibleOwners.has(repo) : !visibleRepoIds.has(repo.id)) {
        include(repo)
      }
    }
  }
  return placeholderRepoIds
}
