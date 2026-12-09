import type { ExecutionHostId, ExecutionHostScope } from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  filterReposForVisibleHosts,
  getVisibleSidebarHostIdSet
} from '../hosts/host-filtering'
import { withoutBotListedFolderWorkspaces } from '../selection/visible-worktrees'
import {
  filterFolderWorkspacesForGroupFilter,
  filterProjectGroupsForGroupFilter,
  filterReposForGroupFilter
} from '../../workspace-view/project-group-filter'
import { filterFolderWorkspacesFromOtherDevices } from '../../workspace-view/workspace-creator-visibility'

/** Host scope first, then the group filter, so empty headers follow the same choice as rows. */
export function sidebarFeedVisibleCatalog(input: {
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  visibleWorkspaceHostIds: readonly ExecutionHostId[] | null
  workspaceHostScope: ExecutionHostScope
  defaultHostId: ExecutionHostId
  hideWorkspacesFromOtherDevices: boolean
  pairedDeviceIdsByEnvironment: Parameters<typeof filterFolderWorkspacesFromOtherDevices>[1]
  botListedWorktreeIdentities: ReadonlySet<string> | undefined
  filterProjectGroupIds: readonly string[]
}): {
  repos: readonly Repo[]
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
} {
  const visibleHostIdSet = getVisibleSidebarHostIdSet(
    input.visibleWorkspaceHostIds,
    input.workspaceHostScope
  )
  const selectedIds = input.filterProjectGroupIds
  const hostVisibleFolders = filterFolderWorkspacesForVisibleHosts(
    withoutBotListedFolderWorkspaces(input.folderWorkspaces, input.botListedWorktreeIdentities),
    input.projectGroups,
    visibleHostIdSet,
    input.defaultHostId
  )
  const deviceVisibleFolders = input.hideWorkspacesFromOtherDevices
    ? filterFolderWorkspacesFromOtherDevices(hostVisibleFolders, input.pairedDeviceIdsByEnvironment)
    : hostVisibleFolders
  return {
    repos: filterReposForGroupFilter(
      filterReposForVisibleHosts(input.repos, visibleHostIdSet, input.defaultHostId),
      selectedIds
    ),
    projectGroups: filterProjectGroupsForGroupFilter(
      filterProjectGroupsForVisibleHosts(
        input.projectGroups,
        visibleHostIdSet,
        input.defaultHostId
      ),
      selectedIds
    ),
    folderWorkspaces: filterFolderWorkspacesForGroupFilter(deviceVisibleFolders, selectedIds)
  }
}
