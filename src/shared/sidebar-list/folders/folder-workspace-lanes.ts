import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import type { HostProjectGroups } from '../hosts/host-project-groups'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../folder-workspaces/folder-workspace-host-id'
import type { WorkspaceStatusDefinition } from '../../worktree/types'
import {
  getWorkspaceStatus,
  getWorkspaceStatusGroupKey
} from '../../workspace/status/workspace-statuses'
import { ALL_GROUP_KEY } from '../sections/group-keys'
import { getPRLaneKey } from '../../workspace-view/workspace-pr-groups'
import { compareCodePoints, compareSidebarText } from '../sorting/text-order'
import type { WorktreeGroupBy } from '../row-types'

/** The group can still be loading on a host that has already listed the folder. */
export type RenderableFolderWorkspace = {
  folderWorkspace: FolderWorkspace
  projectGroup: ProjectGroup | undefined
  placementGroupId: string | null
}

/** Resolve membership before grouping so every mode renders the same folder workspaces (#15362); modes choose lanes only. */
export function getRenderableFolderWorkspaces(
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  groupIndex?: HostProjectGroups
): RenderableFolderWorkspace[] {
  const projectGroupsById = new Map(
    (groupIndex?.groups ?? projectGroups).map((group) => [group.id, group])
  )
  const renderable: RenderableFolderWorkspace[] = []
  for (const folderWorkspace of folderWorkspaces) {
    const placementGroupId = groupIndex
      ? groupIndex.folderGroupId(folderWorkspace)
      : folderWorkspace.projectGroupId
    const projectGroup = placementGroupId ? projectGroupsById.get(placementGroupId) : undefined
    // A visible same-ID group on another host cannot own this folder. Keep it at the root.
    const waitingForOwner =
      placementGroupId === null && (folderWorkspace.executionHostId || folderWorkspace.connectionId)
    if (!projectGroup && !waitingForOwner) {
      continue
    }
    // Stamp an unstamped folder the way catalog adoption does, so its card, label and section name
    // the host it runs on (folder-workspace-execution-host.ts).
    const hostId = folderWorkspace.executionHostId
      ? null
      : getFolderWorkspaceHostId(folderWorkspace, projectGroups)
    renderable.push({
      folderWorkspace:
        hostId && hostId !== LOCAL_EXECUTION_HOST_ID
          ? { ...folderWorkspace, executionHostId: hostId }
          : folderWorkspace,
      projectGroup: projectGroup && (groupIndex?.source(projectGroup) ?? projectGroup),
      placementGroupId
    })
  }
  return renderable
}

/** Switch exhaustively so new grouping modes cannot silently hide folder workspaces again. */
export function getFolderWorkspaceLaneKey(
  folderWorkspace: FolderWorkspace,
  groupBy: Exclude<WorktreeGroupBy, 'repo'>,
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
): string {
  switch (groupBy) {
    case 'workspace-status':
      return getWorkspaceStatusGroupKey(getWorkspaceStatus(folderWorkspace, workspaceStatuses))
    case 'pr-status':
      // Folders cannot resolve a PR; match worktrees without one in the in-progress lane.
      return getPRLaneKey('in-progress')
    case 'none':
      return ALL_GROUP_KEY
  }
}

type FolderWorkspaceDisplayOrder = Pick<
  FolderWorkspace,
  'id' | 'name' | 'sortOrder' | 'manualOrder' | 'executionHostId'
>

/** Match project-group ordering: user rank, then name. */
export function compareFolderWorkspacesForDisplay(
  left: FolderWorkspaceDisplayOrder,
  right: FolderWorkspaceDisplayOrder
): number {
  const leftOrder = left.manualOrder ?? left.sortOrder
  const rightOrder = right.manualOrder ?? right.sortOrder
  return (
    rightOrder - leftOrder ||
    compareSidebarText(left.name, right.name) ||
    compareCodePoints(left.executionHostId ?? '', right.executionHostId ?? '') ||
    compareCodePoints(left.id, right.id)
  )
}
