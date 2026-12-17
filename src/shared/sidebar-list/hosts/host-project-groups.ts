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
  const owners = new Map<string, Set<ExecutionHostId>>()
  if (inputs.hostGroupCatalog && inputs.groupBy === 'repo') {
    for (const group of inputs.hostGroupCatalog) {
      const hosts = owners.get(group.id) ?? new Set<ExecutionHostId>()
      hosts.add(getProjectGroupExecutionHostIdForRows(group, defaultHostId))
      owners.set(group.id, hosts)
    }
  }
  const idFor = (id: string, host: ExecutionHostId): string | null => {
    const hosts = owners.get(id)
    if (!hosts) {
      return id
    }
    // A registration can arrive before its own group. Only direct SSH shares the desktop catalog.
    let owner: ExecutionHostId | undefined = host
    if (!hosts.has(host)) {
      if (host.startsWith('runtime:')) {
        return null
      }
      owner = hosts.has('local') ? 'local' : [...hosts].find((h) => h.startsWith('ssh:'))
      if (!owner) {
        return null
      }
    }
    return hosts.size > 1 && owner !== 'local' ? `${id}:host:${owner}` : id
  }
  const sources = new Map<string, ProjectGroup>()
  const groups =
    owners.size === 0
      ? projectGroups
      : projectGroups.map((group) => {
          const host = getProjectGroupExecutionHostIdForRows(group, defaultHostId)
          const id = idFor(group.id, host) ?? group.id
          const parentGroupId = group.parentGroupId && idFor(group.parentGroupId, host)
          if (group.id === id && group.parentGroupId === parentGroupId) {
            return group
          }
          sources.set(id, group)
          return { ...group, id, parentGroupId }
        })
  return {
    groups,
    idFor,
    source: (group: ProjectGroup) => sources.get(group.id) ?? group,
    repoGroupId: (repo: Pick<Repo, 'projectGroupId' | 'connectionId' | 'executionHostId'>) =>
      repo.projectGroupId &&
      idFor(repo.projectGroupId, getProjectGroupExecutionHostIdForRows(repo, defaultHostId)),
    folderGroupId: (folder: SidebarRowPlanInputs['folderWorkspaces'][number]) =>
      owners.size &&
      (folder.executionHostId ||
        folder.connectionId ||
        (owners.get(folder.projectGroupId)?.size ?? 0) > 1)
        ? idFor(folder.projectGroupId, getFolderWorkspaceHostId(folder, projectGroups))
        : folder.projectGroupId
  }
}

export type HostProjectGroups = ReturnType<typeof indexHostProjectGroups>
