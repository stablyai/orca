import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../folder-workspaces/folder-workspace-host-id'
import type { WorkspaceStatusDefinition } from '../../worktree/types'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey
} from '../../workspace/status/workspace-statuses'
import { ALL_GROUP_KEY } from '../sections/group-keys'
import { getPRLaneKey } from '../../workspace-view/workspace-pr-groups'
import type { WorktreeGroupBy } from '../row-types'

/** Carry the owning ProjectGroup through emission: FolderWorkspaceRow requires it and emitters cannot resolve owners. */
export type RenderableFolderWorkspace = {
  folderWorkspace: FolderWorkspace
  projectGroup: ProjectGroup
}

export function withSidebarFolderHost(
  folder: FolderWorkspace,
  projectGroups: readonly ProjectGroup[]
): FolderWorkspace {
  if (folder.executionHostId) {
    return folder
  }
  const hostId = getFolderWorkspaceHostId(folder, projectGroups)
  return hostId === LOCAL_EXECUTION_HOST_ID ? folder : { ...folder, executionHostId: hostId }
}

/** Resolve membership before grouping so every mode renders the same folder workspaces (#15362); modes choose lanes only. */
export function getRenderableFolderWorkspaces(
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[]
): RenderableFolderWorkspace[] {
  const projectGroupsById = new Map<string, ProjectGroup>()
  const runtimeGroupsByHostAndId = new Map<string, ProjectGroup>()
  for (const group of projectGroups) {
    const hostId = getRepoExecutionHostId(group)
    if (parseExecutionHostId(hostId)?.kind === 'runtime') {
      runtimeGroupsByHostAndId.set(`${hostId}\0${group.id}`, group)
      if (!projectGroupsById.has(group.id)) {
        projectGroupsById.set(group.id, group)
      }
    } else {
      projectGroupsById.set(group.id, group)
    }
  }
  const renderable: RenderableFolderWorkspace[] = []
  for (const folderWorkspace of folderWorkspaces) {
    const folderHost = parseExecutionHostId(folderWorkspace.executionHostId)
    const projectGroup =
      folderHost?.kind === 'runtime'
        ? runtimeGroupsByHostAndId.get(`${folderHost.id}\0${folderWorkspace.projectGroupId}`)
        : projectGroupsById.get(folderWorkspace.projectGroupId)
    // A group filtered out for host visibility legitimately hides its workspaces.
    if (!projectGroup) {
      continue
    }
    renderable.push({
      folderWorkspace: withSidebarFolderHost(folderWorkspace, projectGroups),
      projectGroup
    })
  }
  return renderable
}

export function resolveSidebarFolderHosts(
  folders: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[]
): readonly FolderWorkspace[] {
  return folders.some((folder) => !folder.executionHostId)
    ? folders.map((folder) => withSidebarFolderHost(folder, projectGroups))
    : folders
}

/** Switch exhaustively so new grouping modes cannot silently hide folder workspaces again. */
export function getFolderWorkspaceLaneKey(
  pair: RenderableFolderWorkspace,
  groupBy: Exclude<WorktreeGroupBy, 'repo'>,
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
): string {
  switch (groupBy) {
    case 'workspace-status':
      return getWorkspaceStatusGroupKey(getWorkspaceStatus(pair.folderWorkspace, workspaceStatuses))
    case 'pr-status':
      // Folders cannot resolve a PR; match worktrees without one in the in-progress lane.
      return getPRLaneKey('in-progress')
    case 'none':
      return ALL_GROUP_KEY
  }
}
