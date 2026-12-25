import { groupedBy } from '../../collections/grouped-by'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import {
  fullyHiddenProjectGroupIds,
  isRepoHiddenFromProjects
} from '../../project/catalog/hidden-projects'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import { getDistinctProjectGroups } from '../../project/groups/project-groups'
import type { Repo } from '../../repository/repo-types'
import { getProjectGroupExecutionHostIdForRows } from '../hosts/host-filtering'
import type { SidebarRowPlanInputs } from '../sidebar-row-plan'
import { getProjectGroupingForRepo, type ProjectGroupingIndex } from './project-grouping-index'
import type { OrderedGroupEntry } from './worktree-group-entry'

/** Groups an other-host group with the same name and parents stands in for, holding all their projects: a merged
 *  project row joins only one host's group (#22022). A group left empty on purpose is not one. */
function projectGroupTwinIds(args: {
  projectGroups: readonly ProjectGroup[]
  repos: readonly Repo[]
  orderedGroups: readonly OrderedGroupEntry[]
  projectKeyOf: (repo: Repo) => string
  defaultHostId: ExecutionHostId
}): ReadonlySet<string> {
  const { defaultHostId, projectKeyOf } = args
  const groups = getDistinctProjectGroups(args.projectGroups)
  const groupById = new Map(groups.map((group) => [group.id, group]))
  const hostOf = (group: ProjectGroup): ExecutionHostId =>
    getProjectGroupExecutionHostIdForRows(group, defaultHostId)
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

  const members = args.repos.flatMap((repo) => {
    const group = repo.projectGroupId ? groupById.get(repo.projectGroupId) : undefined
    return group && !isRepoHiddenFromProjects(repo) ? [{ group, project: projectKeyOf(repo) }] : []
  })
  // A drawn project sits under one group; one with no row (all pinned) counts in every group it belongs to.
  const groupIdsByProject = new Map(
    args.orderedGroups.map(([key, { repo }]) => [key, new Set([repo?.projectGroupId])])
  )
  const undrawn = members.filter(({ project }) => !groupIdsByProject.has(project))
  for (const [project, checkouts] of groupedBy(undrawn, (member) => member.project)) {
    groupIdsByProject.set(project, new Set(checkouts.map(({ group }) => group.id)))
  }

  // The other-host groups holding every project of a group.
  const standIns = new Map<string, readonly ProjectGroup[]>()
  for (const { group, project } of members) {
    const groupIds = groupIdsByProject.get(project)
    const candidates =
      standIns.get(group.id) ??
      [...(groupIds ?? [])]
        .flatMap((id) => groupById.get(id ?? '') ?? [])
        .filter((other) => hostOf(other) !== hostOf(group) && samePlace(other, group))
    standIns.set(
      group.id,
      candidates.filter(({ id }) => groupIds?.has(id))
    )
  }
  // Of two groups that stand in for each other, the default host's stays, else the first host's. By host, so
  // nested groups all stay on one side.
  const staysOver = (other: ProjectGroup, group: ProjectGroup): boolean =>
    !standIns.get(other.id)?.includes(group) ||
    hostOf(other) === defaultHostId ||
    (hostOf(group) !== defaultHostId && hostOf(other) < hostOf(group))

  const childrenById = groupedBy(groups, (group) => group.parentGroupId)
  const judged = new Set<string>()
  const isTwin = (group: ProjectGroup): boolean => {
    // Marked before recursing so a malformed parent cycle cannot loop forever.
    if (!judged.has(group.id)) {
      judged.add(group.id)
      const children = childrenById.get(group.id) ?? []
      const replaced =
        standIns.get(group.id)?.some((other) => staysOver(other, group)) ?? children.length > 0
      if (replaced && children.every(isTwin)) {
        twins.add(group.id)
      }
    }
    return twins.has(group.id)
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
  const twins = projectGroupTwinIds({
    projectGroups,
    repos,
    orderedGroups,
    projectKeyOf: ({ id }) => getProjectGroupingForRepo(id, repoMap, projectIndex).key,
    defaultHostId
  })
  return twins.size > 0 ? new Set([...hidden, ...twins]) : hidden
}
