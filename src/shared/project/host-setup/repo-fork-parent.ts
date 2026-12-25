import { foldComparableGitHubHost } from '../../git/remotes/git-remote-host-alias'
import { matchGitRemoteKeyParts, splitGitRemoteKey } from '../../git/remotes/git-remote-identity'
import type { Repo } from '../../repository/repo-types'

/** The saved parent, unless it is the repo's own origin: older imports recorded projects as forks of themselves (#74139). */
export function getRepoForkParent(
  repo: Pick<Repo, 'upstream' | 'gitRemoteIdentity'> | null | undefined
): Repo['upstream'] {
  const parent = repo?.upstream
  // Identity prefers an `upstream` remote over origin, so that name confirms a real parent.
  if (!parent || repo.gitRemoteIdentity?.remoteName === 'upstream') {
    return parent
  }
  const origin = splitGitRemoteKey(repo.gitRemoteIdentity?.canonicalKey, foldComparableGitHubHost)
  const parentKey = splitGitRemoteKey(
    `${parent.host ?? 'github.com'}/${parent.owner}/${parent.repo}`,
    foldComparableGitHubHost
  )
  return origin && parentKey && matchGitRemoteKeyParts(origin, parentKey) !== false ? null : parent
}
