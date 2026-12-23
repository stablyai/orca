import { foldWwwHostAlias, normalizeForgeWebHost } from '../git/remotes/git-remote-host-alias'
import { stripCredentialsFromMessage } from '../git/remotes/git-remote-error'
import { normalizeGitRemoteUrl } from '../git/remotes/git-remote-identity'
import type { Repo } from '../repository/repo-types'

export type TaskSourceRepoCandidate = Partial<
  Pick<Repo, 'id' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'>
>

export type TaskSourceRemoteInfo = {
  remoteUrl: string | null
  canonicalKey: string | null
  hostWithPort: string | null
  effectiveHostWithPort: string | null
  rawBareHost: string | null
  bareHost: string | null
  repoPath: string | null
}

const SCP_USERPASS_PREFIX_RE = /^([^@\s/:]+):[^@\s/]+@/

/** Strips embedded HTTP(S)/SSH/SCP credentials before sharing a Git remote URL with plugins. */
export function sanitizeRemoteUrlForPlugin(remoteUrl: string | null | undefined): string | null {
  const trimmed = remoteUrl?.trim()
  if (!trimmed) {
    return null
  }
  const stripped = stripCredentialsFromMessage(trimmed).replace(SCP_USERPASS_PREFIX_RE, '$1@')
  return stripped || null
}

function defaultPortForRemoteUrl(remoteUrl: string | null): string | null {
  if (!remoteUrl) {
    return null
  }
  const lower = remoteUrl.toLowerCase()
  if (lower.startsWith('https://')) {
    return '443'
  }
  if (lower.startsWith('http://')) {
    return '80'
  }
  return null
}

function splitHostAndPath(key: string): { hostWithPort: string | null; repoPath: string | null } {
  const trimmed = key.trim().replace(/\/+$/, '')
  if (!trimmed) {
    return { hostWithPort: null, repoPath: null }
  }
  const slash = trimmed.indexOf('/')
  return {
    hostWithPort: (slash > 0 ? trimmed.slice(0, slash) : trimmed).trim().toLowerCase() || null,
    repoPath: slash > 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : null
  }
}

/** Extracts normalized remote host/path metadata once so every handler evaluates the same view. */
export function extractTaskSourceRemoteInfo(repo: TaskSourceRepoCandidate): TaskSourceRemoteInfo {
  const remoteUrl = sanitizeRemoteUrlForPlugin(repo.gitRemoteIdentity?.remoteUrl)
  const canonicalKey = repo.gitRemoteIdentity?.canonicalKey?.trim() || null
  const keyForHost =
    (remoteUrl ? normalizeGitRemoteUrl(remoteUrl, { keepPort: true }) : null) ?? canonicalKey
  const { hostWithPort, repoPath } = keyForHost
    ? splitHostAndPath(keyForHost)
    : { hostWithPort: null, repoPath: null }
  const rawBareHost = hostWithPort ? hostWithPort.replace(/:\d+$/, '') : null
  const defaultPort =
    hostWithPort && !hostWithPort.includes(':') ? defaultPortForRemoteUrl(remoteUrl) : null
  const effectiveHostWithPort =
    hostWithPort && defaultPort ? `${hostWithPort}:${defaultPort}` : hostWithPort
  const bareHost = rawBareHost ? normalizeForgeWebHost(foldWwwHostAlias(rawBareHost)) : null
  return {
    remoteUrl,
    canonicalKey,
    hostWithPort,
    effectiveHostWithPort,
    rawBareHost,
    bareHost,
    repoPath
  }
}
