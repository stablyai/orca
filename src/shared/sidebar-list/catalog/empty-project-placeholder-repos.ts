import type { Repo } from '../../repository/repo-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { Worktree } from '../../worktree/types'
import type { SidebarFeedCatalog } from './sidebar-feed-catalog'
import type { WorktreeGroupBy } from '../row-types'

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
    const repoWorktrees = args.worktreesByRepo[repo.id] ?? []
    if (repoWorktrees.length === 0) {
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

/** A stale hidden marker may supply a missing project, but should not replace a known match. */
export function preferConfirmedPlaceholders(
  ids: Set<string>,
  isFallback: (id: string) => boolean,
  projectKeyOf: (id: string) => string
): void {
  const confirmed = new Set<string>()
  for (const id of ids) {
    if (!isFallback(id)) {
      confirmed.add(projectKeyOf(id))
    }
  }
  for (const id of ids) {
    if (isFallback(id) && confirmed.has(projectKeyOf(id))) {
      ids.delete(id)
    }
  }
}

export function preferProjectSetups(
  model: SidebarFeedCatalog['projectGrouping'],
  chosen: ReadonlyMap<string, Repo>
) {
  // The last setup owns the header. Other checkouts still determine which headings split.
  const selected = new Map<string, string>()
  const active = model.projectHostSetups.filter((setup) => {
    const repo = chosen.get(setup.repoId)
    if (!repo) {
      return true
    }
    if (repo.executionHostId !== setup.hostId) {
      return false
    }
    selected.set(setup.repoId, setup.projectId)
    return true
  })
  const others = model.projectHostSetups.filter(
    (setup) =>
      selected.has(setup.repoId) && chosen.get(setup.repoId)?.executionHostId !== setup.hostId
  )
  const grouping = { ...model, projectHostSetups: [...others, ...active] }
  return { grouping, selected }
}

/** A grouped copy can keep its header after filtering another host's last workspace. */
export function resolvePlaceholderOwners(
  repoMap: Map<string, Repo>,
  projectGrouping: SidebarFeedCatalog['projectGrouping'],
  ids: ReadonlySet<string>,
  grouped?: ReadonlyMap<string, Repo>
) {
  if (!grouped?.size || !ids.size) {
    return { repoMap, projectGrouping }
  }
  const overrides = new Map<string, Repo>()
  for (const [id, repo] of grouped) {
    if (ids.has(id) && repoMap.get(id) !== repo) {
      overrides.set(id, repo)
    }
  }
  if (!overrides.size) {
    return { repoMap, projectGrouping }
  }
  return {
    repoMap: new Map([...repoMap, ...overrides]),
    projectGrouping: preferProjectSetups(projectGrouping, overrides).grouping
  }
}
