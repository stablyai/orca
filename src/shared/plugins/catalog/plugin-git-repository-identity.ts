import { parsePluginGitUrl, type ParsedPluginGitUrl } from '../installation/plugin-git-url'

type GitRepositoryIdentity = {
  host: string
  owner: string
  repository: string
  /** Every path segment, so a GitLab subgroup move is a different repository. */
  path: string
}

// Why only these: a self-hosted server may serve `team/Plugin` and `team/plugin` as two repositories,
// and may map different SSH users, protocols, leading `/` paths, or `.git` suffixes to distinct repos.
const CASE_INSENSITIVE_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/** Extracts the host and first owner segment from validated HTTPS/SSH plugin Git URLs. */
export function parseGitRepositoryIdentity(url: string): GitRepositoryIdentity | null {
  const parts = parsePluginGitUrl(url)
  return parts ? repositoryIdentity(parts) : null
}

function repositoryIdentity(parts: ParsedPluginGitUrl): GitRepositoryIdentity | null {
  if (parts.segments.length < 2) {
    return null
  }
  const repository = parts.segments.at(-1)!.replace(/\.git$/i, '')
  if (!repository) {
    return null
  }
  const exactPath = [...parts.segments.slice(0, -1), repository].join('/')
  const path = CASE_INSENSITIVE_GIT_HOSTS.has(parts.host) ? exactPath.toLowerCase() : exactPath
  return { host: parts.host, owner: parts.segments[0]!, repository, path }
}

/** `host/owner` of a repository, with every GitLab subgroup (`gitlab.com/acme/tools`). */
export function gitRepositoryOwnerLabel(url: string): string | null {
  const identity = parseGitRepositoryIdentity(url)
  return identity
    ? [identity.host, ...identity.path.split('/').slice(0, -1)].join('/').toLowerCase()
    : null
}

function isCanonicalHostedGitAuth(parts: ParsedPluginGitUrl): boolean {
  return (
    (parts.protocol === 'https' && parts.username === '') ||
    (parts.protocol === 'ssh' && parts.username === 'git')
  )
}

function normalizedHostedPort(parts: ParsedPluginGitUrl): string {
  return parts.protocol === 'ssh' && parts.port === '22' ? '' : parts.port
}

function isGithubSsh443(parts: ParsedPluginGitUrl): boolean {
  return (
    parts.protocol === 'ssh' &&
    parts.username === 'git' &&
    parts.host === 'ssh.github.com' &&
    parts.port === '443'
  )
}

/** Same repository regardless of URL spelling on known hosted forges; self-hosted servers preserve authority and path form. */
export function isSameGitRepository(left: string, right: string): boolean {
  const aParts = parsePluginGitUrl(left)
  const bParts = parsePluginGitUrl(right)
  if (!aParts || !bParts) {
    return false
  }
  const a = repositoryIdentity(aParts)
  const b = repositoryIdentity(bParts)
  if (!a || !b) {
    return (
      aParts.protocol === bParts.protocol &&
      aParts.syntax === bParts.syntax &&
      aParts.decodedUsername === bParts.decodedUsername &&
      aParts.host === bParts.host &&
      aParts.port === bParts.port &&
      aParts.rawPath.replace(/\/+$/, '') === bParts.rawPath.replace(/\/+$/, '')
    )
  }
  if (isCanonicalHostedGitAuth(aParts) && isCanonicalHostedGitAuth(bParts)) {
    const aHost = isGithubSsh443(aParts) ? 'github.com' : a.host
    const bHost = isGithubSsh443(bParts) ? 'github.com' : b.host
    if (aHost === 'github.com' && bHost === 'github.com') {
      const aPort = isGithubSsh443(aParts) ? '' : normalizedHostedPort(aParts)
      const bPort = isGithubSsh443(bParts) ? '' : normalizedHostedPort(bParts)
      return aPort === bPort && a.path.toLowerCase() === b.path.toLowerCase()
    }
  }
  if (a.host !== b.host) {
    return false
  }
  if (CASE_INSENSITIVE_GIT_HOSTS.has(a.host)) {
    if (normalizedHostedPort(aParts) !== normalizedHostedPort(bParts)) {
      return false
    }
    if (isCanonicalHostedGitAuth(aParts) && isCanonicalHostedGitAuth(bParts)) {
      return a.path === b.path
    }
    return (
      aParts.protocol === bParts.protocol &&
      aParts.decodedUsername === bParts.decodedUsername &&
      a.path === b.path
    )
  }
  return (
    aParts.protocol === bParts.protocol &&
    aParts.port === bParts.port &&
    aParts.decodedUsername === bParts.decodedUsername &&
    aParts.rawPath.replace(/\/+$/, '') === bParts.rawPath.replace(/\/+$/, '')
  )
}

/** Same plugin location: one repository and one directory in it; a moved directory is a move. */
export function isSamePluginSource(
  left: { url: string; path?: string },
  right: { url: string; path?: string }
): boolean {
  return isSameGitRepository(left.url, right.url) && (left.path ?? '') === (right.path ?? '')
}

/** Display form of a plugin location, naming the directory when it is not the repository root. */
export function pluginSourceLabel(source: { url: string; path?: string }): string {
  return source.path ? `${source.url} (${source.path})` : source.url
}
