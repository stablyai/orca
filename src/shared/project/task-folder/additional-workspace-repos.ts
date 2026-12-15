import { isRepoOnCatalogHost } from '../../execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import { isGitRepoKind } from '../../repository/repo-kind'
import type { Repo } from '../../repository/repo-types'
import type { ProjectMember } from '../project-types'

export const MAX_ADDITIONAL_WORKSPACE_REPOS = 128

/** Only registered Git roots on the executing host can become one-off checkouts. */
export function additionalWorkspaceRepos(
  anchor: Repo,
  members: readonly ProjectMember[] | undefined,
  repos: readonly Repo[]
): Repo[] {
  if (!isRepoOnCatalogHost(anchor)) {
    return []
  }
  const repoIds = new Set([anchor.id])
  const paths = new Set([normalizeRuntimePathForComparison(anchor.path)])
  for (const member of members ?? []) {
    if (member.repoId) {
      repoIds.add(member.repoId)
    }
    if (member.sourcePath) {
      paths.add(normalizeRuntimePathForComparison(member.sourcePath))
    }
  }
  const seen = new Set<string>()
  for (const repo of repos) {
    if (isRepoOnCatalogHost(repo) && isGitRepoKind(repo)) {
      if (seen.has(repo.id)) {
        repoIds.add(repo.id)
      }
      seen.add(repo.id)
    }
    if (repoIds.has(repo.id) && isRepoOnCatalogHost(repo)) {
      paths.add(normalizeRuntimePathForComparison(repo.path))
    }
  }
  return repos.filter((repo) => {
    if (!isRepoOnCatalogHost(repo) || !isGitRepoKind(repo) || repoIds.has(repo.id)) {
      return false
    }
    const path = normalizeRuntimePathForComparison(repo.path)
    if (paths.has(path)) {
      return false
    }
    paths.add(path)
    return true
  })
}
