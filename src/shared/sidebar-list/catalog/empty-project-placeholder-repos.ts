import type { Repo } from '../../repository/repo-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import { isDefaultBranchWorkspace } from '../../worktree/visibility/workspace-kinds'
import type { WorktreeGroupBy } from '../row-types'

/** Projects shown by a header alone, each with the listed registration that header acts on. */
export function getEmptyProjectPlaceholderRepos(args: {
  groupBy: WorktreeGroupBy
  /** The listed registrations, one per shown host. */
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  filterRepoIds: readonly string[]
  statusFilteredRepoIds?: ReadonlySet<string>
  /** Scoped planners only keep a header to let the user undo a status filter. */
  statusOnly?: boolean
  sweepsSleepingMainWorktrees: boolean
  hideDefaultBranchWorkspace: boolean
  /** The checkout's own registration; two hosts can share a repo id. */
  repoOf: (worktree: Worktree) => Repo | undefined
  isDefaultBranch?: (worktree: Worktree, repo: Repo) => boolean
  /** Over every loaded repo row: a filter id with no listed copy is ignored, as the row filter does. */
  hiddenProjects: HiddenProjects
  /** Repos whose checkout a VM create in progress has not adopted; its pending row stands for them. */
  pendingVmRepoIds?: ReadonlySet<string>
}): Map<string, Repo> {
  if (args.groupBy !== 'repo' || (args.statusOnly && !args.statusFilteredRepoIds?.size)) {
    return new Map()
  }

  const { repoOf, isDefaultBranch = isDefaultBranchWorkspace } = args
  let listedRepos: ReadonlySet<Repo> | undefined
  const listsOnlyDefaultBranches = (repoWorktrees: readonly Worktree[]): boolean => {
    listedRepos ??= new Set(args.repos)
    let listsAny = false
    for (const worktree of repoWorktrees) {
      const ownRepo = repoOf(worktree)
      if (!ownRepo || !listedRepos.has(ownRepo) || worktree.isArchived) {
        continue
      }
      if (!isDefaultBranch(worktree, ownRepo)) {
        return false
      }
      listsAny = true
    }
    return listsAny
  }
  const listedFilterIds = withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
  const filterSet = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  let visibleRepoIds: Set<string> | undefined
  const placeholderRepos = new Map<string, Repo>()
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
      placeholderRepos.set(repo.id, repo)
      continue
    }
    // Workspace filters must not change persisted Project Group membership (#8865). An unused bare
    // store (#16553) or a default branch hidden by its switch (#55373) has no row, so the header
    // stands in unless the sleeping filter would hide that row.
    if (
      repo.projectGroupId != null ||
      (!args.sweepsSleepingMainWorktrees &&
        (repoWorktrees.some((worktree) => worktree.isBare) ||
          (args.hideDefaultBranchWorkspace && listsOnlyDefaultBranches(repoWorktrees))))
    ) {
      if (!visibleRepoIds) {
        visibleRepoIds = new Set<string>()
        for (let j = 0; j < args.visibleWorktrees.length; j += 1) {
          visibleRepoIds.add(args.visibleWorktrees[j].repoId)
        }
      }
      if (!visibleRepoIds.has(repo.id)) {
        placeholderRepos.set(repo.id, repo)
      }
    }
  }
  return placeholderRepos
}
