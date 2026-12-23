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

const SCHEME_URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i
const SCHEME_USERINFO_RE = /^([a-z][a-z0-9+.-]*:\/\/)[^@\s/]*@/i
const SCP_PASSWORD_PREFIX_RE = /^([^@\s/:]*):[^@\s/]*@/
const QUERY_OR_FRAGMENT_RE = /[?#].*$/

/** Strips embedded credentials, query strings, and fragments before sharing a Git remote URL with plugins. */
export function sanitizeRemoteUrlForPlugin(remoteUrl: string | null | undefined): string | null {
  const trimmed = remoteUrl?.trim()
  if (!trimmed) {
    return null
  }
  if (SCHEME_URL_RE.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      parsed.username = ''
      parsed.password = ''
      parsed.search = ''
      parsed.hash = ''
      return parsed.toString()
    } catch {
      const fallback = trimmed.replace(SCHEME_USERINFO_RE, '$1').replace(QUERY_OR_FRAGMENT_RE, '')
      return fallback || null
    }
  }
  const withoutSecret = trimmed
    .replace(SCP_PASSWORD_PREFIX_RE, (_match, user: string) => (user ? `${user}@` : ''))
    .replace(QUERY_OR_FRAGMENT_RE, '')
  const stripped = stripCredentialsFromMessage(withoutSecret)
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
