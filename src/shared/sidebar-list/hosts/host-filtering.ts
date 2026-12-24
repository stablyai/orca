import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getWorktreeExecutionHostId,
  normalizeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import { isExecutionHostHidden } from '../../execution-host/hidden-remote-hosts'
import type { HostSectionOption } from './host-section-rows'

/** null means "no host filter" — every host is visible. */
export function getVisibleSidebarHostIds(
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null | undefined,
  workspaceHostScope: ExecutionHostScope
): readonly ExecutionHostId[] | null {
  return (
    visibleWorkspaceHostIds ??
    (workspaceHostScope === ALL_EXECUTION_HOSTS_SCOPE ? null : [workspaceHostScope])
  )
}

export function getVisibleSidebarHostIdSet(
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null | undefined,
  workspaceHostScope: ExecutionHostScope
): Set<ExecutionHostId> | null {
  const visibleHostIds = getVisibleSidebarHostIds(visibleWorkspaceHostIds, workspaceHostScope)
  return visibleHostIds ? new Set<ExecutionHostId>(visibleHostIds) : null
}

/** False when addHostSectionRows cannot split rows by host: one host in view, or only one known. */
export function mayDrawHostSections(args: {
  hostOptions: readonly HostSectionOption[]
  workspaceHostScope: ExecutionHostScope
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
}): boolean {
  const visibleHostIds = getVisibleSidebarHostIds(
    args.visibleWorkspaceHostIds,
    args.workspaceHostScope
  )
  return (!visibleHostIds || visibleHostIds.length > 1) && args.hostOptions.length > 1
}

// Use identical host filtering for visible cards and Cmd+1–9 numbering.
export function filterProjectGroupsForVisibleHosts(
  projectGroups: readonly ProjectGroup[],
  visibleHostIdSet: ReadonlySet<ExecutionHostId> | null,
  defaultHostId: ExecutionHostId,
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
): readonly ProjectGroup[] {
  const hasHidden = hiddenHostIds !== undefined && hiddenHostIds.size > 0
  if (!visibleHostIdSet && !hasHidden) {
    return projectGroups
  }
  return projectGroups.filter((group) => {
    const hostId = getProjectGroupExecutionHostIdForRows(group, defaultHostId)
    if (hasHidden && isExecutionHostHidden(hostId, hiddenHostIds)) {
      return false
    }
    return !visibleHostIdSet || visibleHostIdSet.has(hostId)
  })
}

export function filterReposForVisibleHosts(
  repos: readonly Repo[],
  visibleHostIdSet: ReadonlySet<ExecutionHostId> | null,
  defaultHostId: ExecutionHostId,
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
): readonly Repo[] {
  const hasHidden = hiddenHostIds !== undefined && hiddenHostIds.size > 0
  if (!visibleHostIdSet && !hasHidden) {
    return repos
  }
  return repos.filter((repo) => {
    const hostId = getWorktreeExecutionHostId({}, repo, defaultHostId)
    if (hasHidden && isExecutionHostHidden(hostId, hiddenHostIds)) {
      return false
    }
    return !visibleHostIdSet || visibleHostIdSet.has(hostId)
  })
}

export function filterFolderWorkspacesForVisibleHosts(
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  visibleHostIdSet: ReadonlySet<ExecutionHostId> | null,
  defaultHostId: ExecutionHostId,
  hiddenHostIds?: ReadonlySet<ExecutionHostId>
): readonly FolderWorkspace[] {
  const hasHidden = hiddenHostIds !== undefined && hiddenHostIds.size > 0
  if (!visibleHostIdSet && !hasHidden) {
    return folderWorkspaces
  }
  const projectGroupById = new Map(projectGroups.map((group) => [group.id, group]))
  return folderWorkspaces.filter((folderWorkspace) => {
    const hostId = getFolderWorkspaceExecutionHostIdForRows({
      folderWorkspace,
      projectGroup: projectGroupById.get(folderWorkspace.projectGroupId),
      defaultHostId
    })
    if (hasHidden && isExecutionHostHidden(hostId, hiddenHostIds)) {
      return false
    }
    return !visibleHostIdSet || visibleHostIdSet.has(hostId)
  })
}

export function getProjectGroupExecutionHostIdForRows(
  group: Pick<ProjectGroup, 'connectionId' | 'executionHostId'>,
  defaultHostId: ExecutionHostId
): ExecutionHostId {
  const executionHostId = normalizeExecutionHostId(group.executionHostId)
  if (executionHostId) {
    return executionHostId
  }
  return group.connectionId ? toSshExecutionHostId(group.connectionId) : defaultHostId
}

export function getFolderWorkspaceExecutionHostIdForRows({
  folderWorkspace,
  projectGroup,
  defaultHostId
}: {
  folderWorkspace: Pick<FolderWorkspace, 'connectionId' | 'executionHostId'>
  projectGroup: Pick<ProjectGroup, 'connectionId' | 'executionHostId'> | undefined
  defaultHostId: ExecutionHostId
}): ExecutionHostId {
  const explicitFolderHostId = normalizeExecutionHostId(folderWorkspace.executionHostId)
  if (explicitFolderHostId) {
    return explicitFolderHostId
  }
  if (projectGroup) {
    const explicitProjectGroupHostId = normalizeExecutionHostId(projectGroup.executionHostId)
    if (explicitProjectGroupHostId) {
      return explicitProjectGroupHostId
    }
    const projectGroupHostId = getProjectGroupExecutionHostIdForRows(projectGroup, defaultHostId)
    if (projectGroupHostId !== defaultHostId || !folderWorkspace.connectionId) {
      return projectGroupHostId
    }
  }
  return folderWorkspace.connectionId
    ? toSshExecutionHostId(folderWorkspace.connectionId)
    : defaultHostId
}
