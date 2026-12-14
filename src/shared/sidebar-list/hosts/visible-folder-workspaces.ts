import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { WorkspaceStatusDefinition } from '../../worktree/types'
import { filterFolderWorkspacesFromOtherDevices } from '../../workspace-view/workspace-creator-visibility'
import {
  getWorkspaceStatusOnHost,
  isHiddenByWorkspaceStatus,
  type WorkspaceRowFilters
} from '../../workspace-view/workspace-row-filters'
import { withoutBotListedFolderWorkspaces } from '../selection/visible-worktrees'
import {
  filterFolderWorkspacesForVisibleHosts,
  getFolderWorkspaceExecutionHostIdForRows
} from './host-filtering'

/** Folder workspaces skip the row filters, so the host, other-device and status filters apply here;
 *  each status resolves on the workspace's own host, as worktree rows do. */
export function selectVisibleSidebarFolderWorkspaces(args: {
  folderWorkspaces: readonly FolderWorkspace[]
  /** Listed under their bot instead (compute-visible-worktrees.ts). */
  botListedWorktreeIdentities?: ReadonlySet<string>
  projectGroups: readonly ProjectGroup[]
  visibleHostIdSet: ReadonlySet<ExecutionHostId> | null
  defaultHostId: ExecutionHostId
  filters: Pick<
    WorkspaceRowFilters,
    'hideWorkspacesFromOtherDevices' | 'hideWorkspacesByStatus' | 'hiddenWorkspaceStatusIds'
  >
  pairedDeviceIdsByEnvironment: ReadonlyMap<string, string>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}): readonly FolderWorkspace[] {
  const { projectGroups, defaultHostId, filters } = args
  const onVisibleHosts = filterFolderWorkspacesForVisibleHosts(
    withoutBotListedFolderWorkspaces(args.folderWorkspaces, args.botListedWorktreeIdentities),
    projectGroups,
    args.visibleHostIdSet,
    defaultHostId
  )
  const fromVisibleDevices = filters.hideWorkspacesFromOtherDevices
    ? filterFolderWorkspacesFromOtherDevices(onVisibleHosts, args.pairedDeviceIdsByEnvironment)
    : onVisibleHosts
  return withoutStatusHiddenFolderWorkspaces(fromVisibleDevices, args)
}

/** Drops folder workspaces whose status, resolved on their own host, is hidden by the status filter. */
export function withoutStatusHiddenFolderWorkspaces(
  folderWorkspaces: readonly FolderWorkspace[],
  args: {
    projectGroups: readonly ProjectGroup[]
    defaultHostId: ExecutionHostId
    filters: Pick<WorkspaceRowFilters, 'hideWorkspacesByStatus' | 'hiddenWorkspaceStatusIds'>
    workspaceStatuses: readonly WorkspaceStatusDefinition[]
  }
): readonly FolderWorkspace[] {
  const { projectGroups, defaultHostId, filters } = args
  if (!filters.hideWorkspacesByStatus) {
    return folderWorkspaces
  }
  const projectGroupById = new Map(projectGroups.map((group) => [group.id, group]))
  const read = {
    workspaceStatus: (folderWorkspace: FolderWorkspace) =>
      getWorkspaceStatusOnHost(
        folderWorkspace,
        getFolderWorkspaceExecutionHostIdForRows({
          folderWorkspace,
          projectGroup: projectGroupById.get(folderWorkspace.projectGroupId),
          defaultHostId
        }),
        args.workspaceStatuses
      )
  }
  return folderWorkspaces.filter(
    (folderWorkspace) => !isHiddenByWorkspaceStatus(filters, read, folderWorkspace)
  )
}
