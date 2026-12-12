import { isAzureDevOpsOrganizationName } from './azure-devops-organization-name'
import { isUnresolvedSshHostAlias, normalizeBitbucketRemoteHost } from './git-remote-host-alias'

export type GitRemoteIdentity = {
  canonicalKey: string
  remoteName: string
  remoteUrl: string
}

export type GitRemoteKeyParts = {
  host: string
  tail: string
}

/** Split a `canonicalKey` into `host` + path tail so the host can be alias-normalized. */
export function splitGitRemoteKey(
  canonicalKey: string | null | undefined,
  normalizeHost: (host: string) => string
): GitRemoteKeyParts | null {
  const key = canonicalKey?.trim().replace(/\/+$/, '').toLowerCase() ?? ''
  const separator = key.indexOf('/')
  if (separator <= 0 || separator === key.length - 1) {
    return null
  }
  return {
    host: normalizeHost(key.slice(0, separator).replace(/:\d+$/, '')),
    tail: key.slice(separator + 1)
  }
}

/** Compare pasted/probed remote identities; a host-only mismatch is unknown when the probed host is an unexpanded SSH alias. */
export function matchGitRemoteKeyParts(
  identity: GitRemoteKeyParts,
  target: GitRemoteKeyParts
): boolean | 'unknown' {
  if (identity.tail !== target.tail) {
    return false
  }
  if (identity.host === target.host) {
    return true
  }
  return isUnresolvedSshHostAlias(identity.host) ? 'unknown' : false
}

type GitRemoteEntry = {
  name: string
  url: string
}

function stripGitSuffix(path: string): string {
  return path.endsWith('.git') ? path.slice(0, -4) : path
}

function normalizeRemotePath(path: string): string {
  return stripGitSuffix(path.replace(/^\/+/, '').replace(/\/+$/, ''))
}

function normalizeRemoteHost(host: string): string {
  // Why: ssh.bitbucket.org serves bitbucket.org repos, so an SSH clone and an HTTPS clone are one project.
  return normalizeBitbucketRemoteHost(host)
}

/** Azure SSH clone URLs use a different host and a v3 path than the HTTPS remote of the same repo. */
function canonicalAzureSshRemoteKey(host: string, path: string): string | null {
  if (host !== 'ssh.dev.azure.com' && host !== 'vs-ssh.visualstudio.com') {
    return null
  }
  const parts = path.split('/')
  if (parts.length !== 4 || parts[0]?.toLowerCase() !== 'v3') {
    return null
  }
  const organization = parts[1]
  const project = parts[2]
  const repository = parts[3]
  if (!organization || !project || !repository) {
    return null
  }
  if (host === 'ssh.dev.azure.com') {
    return azureHttpsRemoteKey('dev.azure.com', [organization, project, '_git', repository])
  }
  if (!isAzureDevOpsOrganizationName(organization)) {
    return null
  }
  return azureHttpsRemoteKey(`${organization.toLowerCase()}.visualstudio.com`, [
    project,
    '_git',
    repository
  ])
}

function azureHttpsRemoteKey(host: string, segments: readonly string[]): string | null {
  try {
    const parsed = new URL(`https://${host}/${segments.join('/')}`)
    // The caller already removed one trailing .git. A second strip would turn a repository named Repo.git into Repo.
    const path = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '')
    if (!path || parsed.hostname.toLowerCase() !== host.toLowerCase()) {
      return null
    }
    return `${parsed.hostname.toLowerCase()}/${path}`
  } catch {
    return null
  }
}

/** First argument is the stored key. Only that side may be a pre-rewrite Azure SSH identity. */
export function gitRemoteCanonicalKeysMatch(
  storedKey: string | null | undefined,
  requestedKey: string | null | undefined
): boolean {
  if (!storedKey || !requestedKey) {
    return false
  }
  return storedKey === requestedKey || legacyAzureSshCanonicalKey(storedKey) === requestedKey
}

function legacyAzureSshCanonicalKey(storedKey: string): string | null {
  const separator = storedKey.indexOf('/')
  if (separator <= 0) {
    return null
  }
  const host = storedKey.slice(0, separator).toLowerCase()
  if (host !== 'ssh.dev.azure.com' && host !== 'vs-ssh.visualstudio.com') {
    return null
  }
  return canonicalAzureSshRemoteKey(host, storedKey.slice(separator + 1))
}

function canonicalRemoteKey(host: string, path: string, protocol?: string): string {
  // An https URL on the SSH hostname is not the clone form already stored as a project key.
  const sshProtocol = protocol == null || protocol === 'ssh:' || protocol === 'git+ssh:'
  if (!sshProtocol) {
    return `${host}/${path}`
  }
  return canonicalAzureSshRemoteKey(host, path) ?? `${host}/${path}`
}

export function isLocalFilesystemRemote(remoteUrl: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(remoteUrl)
}

export function normalizeGitRemoteUrl(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim()
  if (!trimmed) {
    return null
  }
  if (isLocalFilesystemRemote(trimmed)) {
    return null
  }

  const scpMatch = trimmed.includes('://') ? null : /^([^@\s:]+@)?([^:\s]+):(.+)$/.exec(trimmed)
  if (scpMatch) {
    const host = normalizeRemoteHost(scpMatch[2] ?? '')
    const path = normalizeRemotePath(scpMatch[3] ?? '')
    return host && path ? canonicalRemoteKey(host, path) : null
  }

  try {
    const parsed = new URL(trimmed)
    const host = normalizeRemoteHost(parsed.hostname)
    const path = normalizeRemotePath(parsed.pathname)
    return host && path ? canonicalRemoteKey(host, path, parsed.protocol.toLowerCase()) : null
  } catch {
    return null
  }
}

export function parseGitRemoteVerboseOutput(stdout: string): GitRemoteEntry[] {
  const entries: GitRemoteEntry[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    // Partial clones append their object filter after the fetch marker.
    const match = /^(\S+)\s+(.+?)\s+\(fetch\)(?:\s+\[[^\]\r\n]*\])?$/.exec(line)
    if (!match) {
      continue
    }
    const name = match[1]?.trim()
    const url = match[2]?.trim()
    if (name && url) {
      entries.push({ name, url })
    }
  }
  return entries
}

function primaryRemoteSortKey(entry: GitRemoteEntry): number {
  if (entry.name === 'upstream') {
    return 0
  }
  if (entry.name === 'origin') {
    return 1
  }
  return 2
}

function networkRemotesInPrimaryOrder(stdout: string) {
  return parseGitRemoteVerboseOutput(stdout)
    .map((entry) => ({
      ...entry,
      canonicalKey: normalizeGitRemoteUrl(entry.url)
    }))
    .filter((entry): entry is GitRemoteEntry & { canonicalKey: string } => !!entry.canonicalKey)
    .sort((left, right) => {
      const priority = primaryRemoteSortKey(left) - primaryRemoteSortKey(right)
      return priority === 0 ? left.name.localeCompare(right.name, 'en') : priority
    })
}

export function deriveGitRemoteIdentity(stdout: string): GitRemoteIdentity | null {
  const selected = networkRemotesInPrimaryOrder(stdout)[0]
  return selected
    ? {
        canonicalKey: selected.canonicalKey,
        remoteName: selected.name,
        remoteUrl: selected.url
      }
    : null
}

/** The remote that plays origin's role when origin is missing or a local path, picked as project identity picks it. */
export function deriveOriginStandInRemoteName(stdout: string): string | null {
  const selected = networkRemotesInPrimaryOrder(stdout).find((entry) => entry.name !== 'upstream')
  return selected && selected.name !== 'origin' ? selected.name : null
}
