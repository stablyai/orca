export type GitRepositoryIdentity = {
  host: string
  owner: string
  repository: string
  /** Every path segment, so a GitLab subgroup move is a different repository. */
  path: string
}

type ParsedGitUrl = {
  protocol: 'https' | 'ssh'
  username: string
  host: string
  port: string
  rawPath: string
  search: string
  hash: string
}

// Why only these: a self-hosted server may serve `team/Plugin` and `team/plugin` as two repositories,
// and may map different SSH users, protocols, leading `/` paths, or `.git` suffixes to distinct repos.
const CASE_INSENSITIVE_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

function parseGitUrlParts(url: string): ParsedGitUrl | null {
  const trimmed = url.trim()
  const scp = /^([^\s@/:]+)@([^\s:]+):(.+)$/.exec(trimmed)
  if (scp) {
    return {
      protocol: 'ssh',
      username: scp[1]!,
      host: scp[2]!.toLowerCase(),
      port: '',
      rawPath: scp[3]!,
      search: '',
      hash: ''
    }
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') {
      return null
    }
    return {
      protocol: parsed.protocol === 'https:' ? 'https' : 'ssh',
      username: parsed.username,
      host: parsed.hostname.toLowerCase(),
      port: parsed.port,
      rawPath: parsed.pathname,
      search: parsed.search,
      hash: parsed.hash
    }
  } catch {
    return null
  }
}

/** Extracts the host and first owner segment from the HTTPS/SSH Git forms the
 * installer accepts. It is intentionally only a provenance parser. */
export function parseGitRepositoryIdentity(url: string): GitRepositoryIdentity | null {
  const parts = parseGitUrlParts(url)
  return parts ? repositoryIdentity(parts.host, parts.rawPath) : null
}

function repositoryIdentity(host: string, repositoryPath: string): GitRepositoryIdentity | null {
  const segments = repositoryPath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
  // Why: the scp form is not normalized, so `stablyai/../evil` would read as the official owner.
  if (segments.length < 2 || segments.includes('..')) {
    return null
  }
  const repository = segments.at(-1)!.replace(/\.git$/i, '')
  if (!repository) {
    return null
  }
  const lowerHost = host.toLowerCase()
  const exactPath = [...segments.slice(0, -1), repository].join('/')
  const path = CASE_INSENSITIVE_GIT_HOSTS.has(lowerHost) ? exactPath.toLowerCase() : exactPath
  return { host: lowerHost, owner: segments[0]!, repository, path }
}

/** `host/owner` of a repository, with every GitLab subgroup (`gitlab.com/acme/tools`). */
export function gitRepositoryOwnerLabel(url: string): string | null {
  const identity = parseGitRepositoryIdentity(url)
  return identity
    ? [identity.host, ...identity.path.split('/').slice(0, -1)].join('/').toLowerCase()
    : null
}

function isCanonicalHostedGitAuth(parts: ParsedGitUrl): boolean {
  return (
    (parts.protocol === 'https' && parts.username === '') ||
    (parts.protocol === 'ssh' && parts.username === 'git')
  )
}

/** Same repository regardless of URL spelling on known hosted forges; self-hosted servers preserve authority and path form. */
export function isSameGitRepository(left: string, right: string): boolean {
  const aParts = parseGitUrlParts(left)
  const bParts = parseGitUrlParts(right)
  const a = aParts ? repositoryIdentity(aParts.host, aParts.rawPath) : null
  const b = bParts ? repositoryIdentity(bParts.host, bParts.rawPath) : null
  if (!aParts || !bParts || !a || !b) {
    return left.trim() === right.trim()
  }
  if (
    a.host !== b.host ||
    aParts.port !== bParts.port ||
    aParts.search !== bParts.search ||
    aParts.hash !== bParts.hash
  ) {
    return false
  }
  if (CASE_INSENSITIVE_GIT_HOSTS.has(a.host)) {
    if (isCanonicalHostedGitAuth(aParts) && isCanonicalHostedGitAuth(bParts)) {
      return a.path === b.path
    }
    return (
      aParts.protocol === bParts.protocol &&
      aParts.username === bParts.username &&
      a.path === b.path
    )
  }
  return (
    aParts.protocol === bParts.protocol &&
    aParts.username === bParts.username &&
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
