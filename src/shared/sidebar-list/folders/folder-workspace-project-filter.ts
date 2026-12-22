import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { FolderWorkspace } from '../../folder-workspaces/folder-workspace-types'
import {
  isRepoHiddenFromProjects,
  withoutHiddenFilterRepoIds,
  type HiddenProjects
} from '../../project/catalog/hidden-projects'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import {
  getDistinctProjectGroups,
  getProjectGroupSubtreeIds
} from '../../project/groups/project-groups'
import type { Repo } from '../../repository/repo-types'
import { filterProjectGroupsForVisibleHosts } from '../hosts/host-filtering'

export type FolderProjectFilterRepo = Pick<
  Repo,
  'id' | 'projectGroupId' | 'hiddenAt' | 'connectionId' | 'executionHostId'
>

export type FolderProjectFilter = {
  readonly filterRepoIds: readonly string[]
  readonly repos: readonly FolderProjectFilterRepo[]
  readonly hiddenProjects: HiddenProjects
}

type FolderProjectFilterArgs = FolderProjectFilter & {
  readonly projectGroups: readonly ProjectGroup[]
  readonly visibleHostIds?: ReadonlySet<ExecutionHostId> | null
  readonly defaultHostId?: ExecutionHostId
}

function groupsForFilter(args: FolderProjectFilterArgs): readonly ProjectGroup[] {
  if (!args.visibleHostIds) {
    return args.projectGroups
  }
  // Retain off-host ancestors but let a visible copy win when two hosts share a group ID.
  const shown = filterProjectGroupsForVisibleHosts(
    args.projectGroups,
    args.visibleHostIds,
    args.defaultHostId ?? LOCAL_EXECUTION_HOST_ID
  )
  return [...args.projectGroups, ...shown]
}

/** Null leaves folders alone. An active filter matches the selected projects' groups and ancestors. */
export function getAllowedFolderProjectGroupIds(
  args: FolderProjectFilterArgs
): ReadonlySet<string> | null {
  if (args.filterRepoIds.length === 0) {
    return null
  }
  const effectiveFilterRepoIds = withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
  if (effectiveFilterRepoIds.length === 0) {
    return null
  }
  const selectedRepoIds = new Set(effectiveFilterRepoIds)
  const parentGroupIdById = new Map(
    groupsForFilter(args).map((group) => [group.id, group.parentGroupId])
  )
  const allowedGroupIds = new Set<string>()
  for (const repo of args.repos) {
    if (!selectedRepoIds.has(repo.id) || isRepoHiddenFromProjects(repo) || !repo.projectGroupId) {
      continue
    }
    let currentGroupId: string | null | undefined = repo.projectGroupId
    while (currentGroupId && !allowedGroupIds.has(currentGroupId)) {
      allowedGroupIds.add(currentGroupId)
      currentGroupId = parentGroupIdById.get(currentGroupId)
    }
  }
  return allowedGroupIds
}

export function filterFolderWorkspacesForSelectedRepos<
  T extends Pick<FolderWorkspace, 'projectGroupId'>
>(folderWorkspaces: readonly T[], args: FolderProjectFilterArgs): readonly T[] {
  if (folderWorkspaces.length === 0) {
    return folderWorkspaces
  }
  const allowedGroupIds = getAllowedFolderProjectGroupIds(args)
  if (!allowedGroupIds) {
    return folderWorkspaces
  }
  return folderWorkspaces.filter((folder) => allowedGroupIds.has(folder.projectGroupId))
}

/** Reveal a related project, clearing the filter only when no listed project can reveal the folder. */
export function resolveFolderFilterRepoIdsForReveal(
  args: FolderProjectFilterArgs & {
    readonly projectGroupId: string | null
    readonly targetHostId: ExecutionHostId
  }
): string[] | null {
  if (
    !args.projectGroupId ||
    !args.projectGroups.some((group) => group.id === args.projectGroupId)
  ) {
    return null
  }
  const allowedGroupIds = getAllowedFolderProjectGroupIds(args)
  if (!allowedGroupIds || allowedGroupIds.has(args.projectGroupId)) {
    return null
  }
  const subtree = getProjectGroupSubtreeIds(
    getDistinctProjectGroups(groupsForFilter(args)),
    args.projectGroupId
  )
  let candidate: FolderProjectFilterRepo | undefined
  for (const repo of args.repos) {
    if (
      !repo.projectGroupId ||
      !subtree.has(repo.projectGroupId) ||
      isRepoHiddenFromProjects(repo)
    ) {
      continue
    }
    candidate ??= repo
    if (getRepoExecutionHostId(repo) === args.targetHostId) {
      candidate = repo
      break
    }
  }
  return candidate ? [...args.filterRepoIds, candidate.id] : []
}
