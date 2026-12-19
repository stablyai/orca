import { getRepoExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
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

export type FolderProjectFilterRepo = Pick<
  Repo,
  'id' | 'projectGroupId' | 'hiddenAt' | 'connectionId' | 'executionHostId'
>

export type FolderProjectFilterArgs = {
  readonly filterRepoIds: readonly string[]
  readonly repos: readonly FolderProjectFilterRepo[]
  readonly projectGroups: readonly Pick<ProjectGroup, 'id' | 'parentGroupId'>[]
  readonly hiddenProjects?: HiddenProjects
}

/**
 * Resolve project group IDs whose folder workspaces match the active project filter.
 * Returns null when the project filter is inactive; an empty Set hides all folder workspaces.
 */
export function getAllowedFolderProjectGroupIds(
  args: FolderProjectFilterArgs
): ReadonlySet<string> | null {
  if (args.filterRepoIds.length === 0) {
    return null
  }
  const effectiveFilterRepoIds = args.hiddenProjects
    ? withoutHiddenFilterRepoIds(args.filterRepoIds, args.hiddenProjects)
    : args.filterRepoIds
  if (effectiveFilterRepoIds.length === 0) {
    return null
  }
  const selectedRepoIds = new Set(effectiveFilterRepoIds)
  const parentGroupIdById = new Map(
    args.projectGroups.map((group) => [group.id, group.parentGroupId])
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
  if (allowedGroupIds.size === 0) {
    return []
  }
  if (folderWorkspaces.every((folder) => allowedGroupIds.has(folder.projectGroupId))) {
    return folderWorkspaces
  }
  return folderWorkspaces.filter((folder) => allowedGroupIds.has(folder.projectGroupId))
}

/**
 * Compute the next filterRepoIds needed to reveal a hidden folder workspace.
 * Returns null when the active project filter already allows the folder.
 */
export function resolveFolderFilterRepoIdsForReveal(
  args: FolderProjectFilterArgs & {
    readonly projectGroupId: string | null
    readonly targetHostId?: ExecutionHostId
  }
): string[] | null {
  const allowedGroupIds = getAllowedFolderProjectGroupIds(args)
  if (
    !allowedGroupIds ||
    (args.projectGroupId !== null && allowedGroupIds.has(args.projectGroupId))
  ) {
    return null
  }
  if (args.projectGroupId !== null) {
    const subtreeIds = getProjectGroupSubtreeIds(
      getDistinctProjectGroups(args.projectGroups),
      args.projectGroupId
    )
    let fallbackCandidate: FolderProjectFilterRepo | undefined
    let hostMatchCandidate: FolderProjectFilterRepo | undefined
    for (const repo of args.repos) {
      if (
        isRepoHiddenFromProjects(repo) ||
        typeof repo.projectGroupId !== 'string' ||
        !subtreeIds.has(repo.projectGroupId)
      ) {
        continue
      }
      fallbackCandidate ??= repo
      if (args.targetHostId && getRepoExecutionHostId(repo) === args.targetHostId) {
        hostMatchCandidate = repo
        break
      }
    }
    const candidate = hostMatchCandidate ?? fallbackCandidate
    if (candidate && !args.filterRepoIds.includes(candidate.id)) {
      return [...args.filterRepoIds, candidate.id]
    }
  }
  return []
}
