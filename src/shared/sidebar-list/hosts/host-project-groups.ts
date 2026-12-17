import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import type { SidebarRowPlanInputs } from '../sidebar-row-plan'
import { getProjectGroupExecutionHostIdForRows } from './host-filtering'
import { getFolderWorkspaceHostId } from '../../folder-workspaces/folder-workspace-host-id'

// An orcad migration can leave two independent host catalogs with the same group id.
export function indexHostProjectGroups(
  inputs: Pick<
    SidebarRowPlanInputs,
    'projectGroups' | 'hostGroupCatalog' | 'defaultHostId' | 'groupBy'
  >
) {
  const { projectGroups, defaultHostId } = inputs
  const seen = new Map<string, ExecutionHostId>()
  const split = new Set<string>()
  if (inputs.hostGroupCatalog && inputs.groupBy === 'repo') {
    for (const group of inputs.hostGroupCatalog) {
      const host = getProjectGroupExecutionHostIdForRows(group, defaultHostId)
      const prior = seen.get(group.id)
      if (prior && prior !== host) {
        split.add(group.id)
      }
      seen.set(group.id, host)
    }
  }
  const idFor = (id: string, host: ExecutionHostId): string =>
    split.has(id) && host !== 'local' ? `${id}:host:${host}` : id
  const sources = new Map<string, ProjectGroup>()
  const groups =
    split.size === 0
      ? projectGroups
      : projectGroups.map((group) => {
          const host = getProjectGroupExecutionHostIdForRows(group, defaultHostId)
          const id = idFor(group.id, host)
          const parentGroupId = group.parentGroupId && idFor(group.parentGroupId, host)
          if (group.id === id && group.parentGroupId === parentGroupId) {
            return group
          }
          sources.set(id, group)
          return { ...group, id, parentGroupId }
        })
  return {
    groups,
    split,
    source: (group: ProjectGroup) => sources.get(group.id) ?? group,
    repoGroupId: (repo: Pick<Repo, 'projectGroupId' | 'connectionId' | 'executionHostId'>) =>
      repo.projectGroupId &&
      idFor(repo.projectGroupId, getProjectGroupExecutionHostIdForRows(repo, defaultHostId)),
    folderGroupId: (folder: SidebarRowPlanInputs['folderWorkspaces'][number]) =>
      split.has(folder.projectGroupId)
        ? idFor(folder.projectGroupId, getFolderWorkspaceHostId(folder, projectGroups))
        : folder.projectGroupId
  }
}

export type HostProjectGroups = ReturnType<typeof indexHostProjectGroups>
