import { isRepoHiddenFromProjects } from '../../project/catalog/hidden-projects'
import { isPickedGitHubAvatar } from '../../repository/appearance/repo-icon'
import type { Repo } from '../../repository/repo-types'
import { getProjectGroupingForRepo, type ProjectGroupingIndex } from './project-section-grouping'

// Detection sets only images, and a picked favicon looks like a detected one; null is a Reset to letters.
function iconRank({ repoIcon }: Repo): number {
  if (repoIcon === undefined) {
    return 0
  }
  return repoIcon?.type !== 'image' ||
    repoIcon.source === 'upload' ||
    isPickedGitHubAvatar(repoIcon)
    ? 2
    : 1
}

/** The checkout whose icon a merged project header draws, filtered out or not (#47096); built in one pass on first call. */
export function createProjectIconRepoLookup(
  repos: readonly Repo[],
  repoMap: ReadonlyMap<string, Repo>,
  projectIndex: ProjectGroupingIndex | null
): (sectionKey: string) => Repo | undefined {
  let iconRepoByKey: Map<string, Repo> | null = null
  const build = (): Map<string, Repo> => {
    const built = new Map<string, Repo>()
    for (const repo of repos) {
      if (isRepoHiddenFromProjects(repo)) {
        continue
      }
      const { key } = getProjectGroupingForRepo(repo.id, repoMap, projectIndex)
      const current = built.get(key)
      if (!current || iconRank(repo) > iconRank(current)) {
        built.set(key, repo)
      }
    }
    return built
  }
  return (sectionKey) => {
    iconRepoByKey ??= build()
    return iconRepoByKey.get(sectionKey)
  }
}
