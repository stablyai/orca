import type { Repo } from '../../repository/repo-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import {
  isDefaultBranchWorkspace,
  isFolderRootWorkspace
} from '../../worktree/visibility/workspace-kinds'
import type { WorktreeGroupBy } from '../row-types'

/** Projects shown by a header alone, each with the listed registration that header acts on. */
export function getEmptyProjectPlaceholderRepos(args: {
  groupBy: WorktreeGroupBy
  /** The listed registrations, one per shown host. */
  repos: readonly Repo[]
  worktreesByRepo: Readonly<Record<string, readonly Worktree[] | undefined>>
  visibleWorktrees: readonly Worktree[]
  filterRepoIds: readonly string[]
  sweepsSleepingMainWorktrees: boolean
  hideDefaultBranchWorkspace: boolean
  hideFolderRootWorkspaces: boolean
  /** When sleeping main worktrees are swept, non-bare active hidden roots still keep their header. */
  isSleeping?: (worktree: Worktree) => boolean
  /** The checkout's own registration; two hosts can share a repo id. */
  repoOf: (worktree: Worktree) => Repo | undefined
  isDefaultBranch?: (worktree: Worktree, repo: Repo) => boolean
  isFolderRoot?: (worktree: Worktree, repo: Repo) => boolean
  /** Over every loaded repo row: a filter id with no listed copy is ignored, as the row filter does. */
  hiddenProjects: HiddenProjects
  /** Repos whose checkout a VM create in progress has not adopted; its pending row stands for them. */
  pendingVmRepoIds?: ReadonlySet<string>
}): Map<string, Repo> {
  if (args.groupBy !== 'repo') {
    return new Map()
  }

  const {
    repoOf,
    isDefaultBranch = isDefaultBranchWorkspace,
    isFolderRoot = isFolderRootWorkspace
  } = args
  let listedRepos: ReadonlySet<Repo> | undefined
  const listsOnlyHiddenRoots = (repoWorktrees: readonly Worktree[]): boolean => {
    listedRepos ??= new Set(args.repos)
    let listsAny = false
    let hasUnsweptHiddenRoot = !args.sweepsSleepingMainWorktrees
    for (const worktree of repoWorktrees) {
      const ownRepo = repoOf(worktree)
      if (!ownRepo || !listedRepos.has(ownRepo) || worktree.isArchived) {
        continue
      }
      const hiddenRoot =
        (args.hideDefaultBranchWorkspace && isDefaultBranch(worktree, ownRepo)) ||
        (args.hideFolderRootWorkspaces && isFolderRoot(worktree, ownRepo))
      if (!hiddenRoot) {
        return false
      }
      listsAny = true
      if (!hasUnsweptHiddenRoot && !worktree.isBare && args.isSleeping?.(worktree) === false) {
        hasUnsweptHiddenRoot = true
      }
    }
    return listsAny && hasUnsweptHiddenRoot
  }
  const listedFilterIds = withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
  const filterSet = listedFilterIds.length > 0 ? new Set(listedFilterIds) : null
  let visibleRepoIds: Set<string> | undefined
  const placeholderRepos = new Map<string, Repo>()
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
    if (repoWorktrees.length === 0) {
      placeholderRepos.set(repo.id, repo)
      continue
    }
    // Workspace filters must not change persisted Project Group membership (#8865). An unused bare
    // store (#16553) or a root workspace hidden by its switch (#55373) has no row, so the header
    // stands in unless the sleeping filter would hide that row.
    if (
      repo.projectGroupId != null ||
      (!args.sweepsSleepingMainWorktrees && repoWorktrees.some((worktree) => worktree.isBare)) ||
      ((args.hideDefaultBranchWorkspace || args.hideFolderRootWorkspaces) &&
        listsOnlyHiddenRoots(repoWorktrees))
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
