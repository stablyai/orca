import { isPathInsideOrEqual } from '../file-access/cross-platform-path'
import { getRepoExecutionHostId } from '../execution-host/execution-host'
import { getProjectGroupSubtreeIds } from '../project/groups/project-groups'
import { isGitRepoKind } from '../repository/repo-kind'

import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'

const EMPTY_REPOS: Repo[] = []

export function getFolderSourceRepos(
  repos: readonly Repo[],
  projectGroups: readonly ProjectGroup[],
  projectGroup: ProjectGroup | null
): Repo[] {
  if (!projectGroup?.parentPath) {
    return EMPTY_REPOS
  }
  const folderPath = projectGroup.parentPath
  const projectGroupHostId = getRepoExecutionHostId(projectGroup)
  // A same-ID group on another host can have a different subtree.
  const groupIds = getProjectGroupSubtreeIds(
    projectGroups.filter((group) => getRepoExecutionHostId(group) === projectGroupHostId),
    projectGroup.id
  )
  return repos.filter(
    (repo) =>
      isGitRepoKind(repo) &&
      getRepoExecutionHostId(repo) === projectGroupHostId &&
      ((typeof repo.projectGroupId === 'string' && groupIds.has(repo.projectGroupId)) ||
        isPathInsideOrEqual(folderPath, repo.path))
  )
}
