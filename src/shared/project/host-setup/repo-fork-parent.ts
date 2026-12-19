import {
  foldComparableGitHubHost,
  isUnresolvedSshHostAlias
} from '../../git/remotes/git-remote-host-alias'
import { normalizeGitRemoteUrl, splitGitRemoteKey } from '../../git/remotes/git-remote-identity'
import type { GitHubRepositoryIdentity } from '../../github/repositories/repository-identity'
import { isDefaultGitHubHost } from '../../github/repositories/repository-identity-key'
import type { Repo } from '../../repository/repo-types'

function normalizeForkComparisonHost(rawHost: string | undefined): string | null {
  const trimmed = rawHost?.trim()
  if (!trimmed) {
    return null
  }
  const folded = foldComparableGitHubHost(trimmed)
  return isDefaultGitHubHost(folded) ? 'github.com' : folded
}

function extractHttpRemoteHost(remoteUrl: string | undefined): string | null {
  const trimmed = remoteUrl?.trim()
  if (!trimmed) {
    return null
  }
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host || null : null
  } catch {
    return null
  }
}

function isSshRemoteUrl(remoteUrl: string | undefined): boolean {
  const trimmed = remoteUrl?.trim()
  if (!trimmed) {
    return true
  }
  if (!trimmed.includes('://')) {
    return !/^[A-Za-z]:[/\\]/.test(trimmed) && /^[^/\\\s:]+:\/?[^/\\\s]/.test(trimmed)
  }
  try {
    const protocol = new URL(trimmed).protocol.toLowerCase()
    return protocol === 'ssh:' || protocol === 'git+ssh:'
  } catch {
    return false
  }
}

/** Suppresses self-referencing `upstream` metadata while keeping legacy and `upstream`-remote forks visible. */
export function getRepoForkParent(
  repo: Pick<Repo, 'kind' | 'upstream' | 'gitRemoteIdentity'> | null | undefined
): GitHubRepositoryIdentity | null {
  if (!repo || repo.kind === 'folder' || !repo.upstream) {
    return null
  }
  const owner = typeof repo.upstream.owner === 'string' ? repo.upstream.owner.trim() : ''
  const name = typeof repo.upstream.repo === 'string' ? repo.upstream.repo.trim() : ''
  if (!owner || !name) {
    return null
  }
  const remote = repo.gitRemoteIdentity
  // deriveGitRemoteIdentity prefers the exact `upstream` Git remote over `origin`, so matching it confirms a real fork.
  if (!remote || remote.remoteName?.trim() === 'upstream') {
    return repo.upstream
  }
  const canonical =
    (remote.remoteUrl ? normalizeGitRemoteUrl(remote.remoteUrl) : null) ?? remote.canonicalKey
  const remoteParts = splitGitRemoteKey(canonical, foldComparableGitHubHost)
  if (
    remoteParts &&
    remoteParts.tail.replace(/\.git$/i, '') === `${owner.toLowerCase()}/${name.toLowerCase()}`
  ) {
    const httpRemoteHost = extractHttpRemoteHost(remote.remoteUrl)
    const upstreamHost = normalizeForkComparisonHost(repo.upstream.host) ?? 'github.com'
    const remoteHost = normalizeForkComparisonHost(httpRemoteHost ?? remoteParts.host)
    if (
      upstreamHost === remoteHost ||
      (remoteHost !== null &&
        !remoteHost.includes(':') &&
        !remoteHost.startsWith('[') &&
        isSshRemoteUrl(remote.remoteUrl) &&
        isUnresolvedSshHostAlias(remoteHost))
    ) {
      return null
    }
  }
  return repo.upstream
}
