import { groupedBy } from '../../collections/grouped-by'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import { fullyHiddenProjectGroupIds, isRepoHidden } from '../../project/catalog/hidden-projects'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import { getDistinctProjectGroups } from '../../project/groups/project-groups'
import type { Repo } from '../../repository/repo-types'
import { getProjectGroupExecutionHostIdForRows } from '../hosts/host-filtering'
import type { SidebarRowPlanInputs } from '../sidebar-row-plan'
import { getProjectGroupingForRepo, type ProjectGroupingIndex } from './project-grouping-index'
import type { OrderedGroupEntry } from './worktree-group-entry'

/** Groups whose every project already shows under another host's group with the same name and parents: a merged
 *  project row joins only one host's group (#22022). A group left empty on purpose is not one. */
function projectGroupTwinIds(args: {
  projectGroups: readonly ProjectGroup[]
  repos: readonly Repo[]
  /** The group whose header a repo's project row sits under; undefined while no row shows it. */
  shownGroupIdOf: (repo: Repo) => string | null | undefined
  defaultHostId: ExecutionHostId
}): ReadonlySet<string> {
  const groups = getDistinctProjectGroups(args.projectGroups)
  const groupById = new Map(groups.map((group) => [group.id, group]))
  const hostOf = (group: ProjectGroup): ExecutionHostId =>
    getProjectGroupExecutionHostIdForRows(group, args.defaultHostId)
  const twins = new Set<string>()
  if (new Set(groups.map(hostOf)).size < 2) {
    return twins
  }
  const samePlace = (left: ProjectGroup, right: ProjectGroup): boolean => {
    const seen = new Set<string>()
    let a: ProjectGroup | undefined = left
    let b: ProjectGroup | undefined = right
    while (a && b && a.name === b.name && !seen.has(a.id)) {
      seen.add(a.id)
      a = a.parentGroupId ? groupById.get(a.parentGroupId) : undefined
      b = b.parentGroupId ? groupById.get(b.parentGroupId) : undefined
    }
    return !a && !b
  }

  // The one other-host group showing each group's projects; null once any project shows elsewhere.
  const shownUnder = new Map<string, string | null>()
  for (const repo of args.repos) {
    const own = repo.projectGroupId ? groupById.get(repo.projectGroupId) : undefined
    if (!own || isRepoHidden(repo) || shownUnder.get(own.id) === null) {
      continue
    }
    const shown = groupById.get(args.shownGroupIdOf(repo) ?? '')
    const shownByTwin =
      shown !== undefined &&
      (shownUnder.get(own.id) ?? shown.id) === shown.id &&
      hostOf(shown) !== hostOf(own) &&
      samePlace(shown, own)
    shownUnder.set(own.id, shownByTwin ? shown.id : null)
  }

  const childrenById = groupedBy(groups, (group) => group.parentGroupId)
  const judged = new Set<string>()
  const isTwin = ({ id }: ProjectGroup): boolean => {
    // Marked before recursing so a malformed parent cycle cannot loop forever.
    if (!judged.has(id)) {
      judged.add(id)
      const children = childrenById.get(id) ?? []
      const twinId = shownUnder.get(id)
      if (twinId !== null && (twinId || children.length > 0) && children.every(isTwin)) {
        twins.add(id)
      }
    }
    return twins.has(id)
  }
  groups.forEach(isTwin)
  return twins
}

/** Groups that get no header while empty. Under host sections every host lists its own. */
export function projectGroupIdsHiddenWhenEmpty(
  inputs: Pick<
    SidebarRowPlanInputs,
    'groupBy' | 'hostScoped' | 'projectGroups' | 'repos' | 'repoMap' | 'defaultHostId'
  >,
  orderedGroups: readonly OrderedGroupEntry[],
  projectIndex: ProjectGroupingIndex | null
): ReadonlySet<string> {
  const { projectGroups, repos, repoMap, defaultHostId } = inputs
  const hidden = fullyHiddenProjectGroupIds(projectGroups, repos)
  if (inputs.groupBy !== 'repo' || inputs.hostScoped) {
    return hidden
  }
  const sectionByKey = new Map(orderedGroups)
  const twins = projectGroupTwinIds({
    projectGroups,
    repos,
    shownGroupIdOf: ({ id }) =>
      sectionByKey.get(getProjectGroupingForRepo(id, repoMap, projectIndex).key)?.repo
        ?.projectGroupId,
    defaultHostId
  })
  return twins.size > 0 ? new Set([...hidden, ...twins]) : hidden
}
