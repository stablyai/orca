import { isUnresolvedSshHostAlias, normalizeBitbucketRemoteHost } from './git-remote-host-alias'
import { decodeURIComponentOrOriginal } from '../../text/lenient-uri-decoding'

export type GitRemoteIdentity = {
  canonicalKey: string
  remoteName: string
  remoteUrl: string
  /** Set when an SSH remote's web UI is not at `https://<host>`. */
  webOrigin?: string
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
  return !identity.host.startsWith('[') && isUnresolvedSshHostAlias(identity.host)
    ? 'unknown'
    : false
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

/** Git also accepts `[host]` and `[host:port]`; every form gets the key of its ssh:// URL. */
export function unwrapBracketedScpHost(host: string): string {
  if (!host.startsWith('[')) {
    return host
  }
  try {
    return new URL(`ssh://${host}`).hostname
  } catch {
    return host.replace(/^\[|(?::\d+)?\]$/g, '')
  }
}

export function isLocalFilesystemRemote(remoteUrl: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(remoteUrl)
}

/** Mirror proxies put the upstream clone URL inside their own path (e.g. /https://github.com/org/repo). */
export function hasEmbeddedUrlScheme(path: string): boolean {
  return /(?:^|\/)(?:https?|ssh|git|git\+ssh|ssh\+git):(?:\/|$)/i.test(
    decodeURIComponentOrOriginal(path)
  )
}

function httpScheme(url: string): string | null {
  return /^(https?):\/\//i.exec(url.trim())?.[1]?.toLowerCase() ?? null
}

/** Only URLs with the same HTTP scheme can disagree on the port: one server uses different ports for SSH, HTTP and HTTPS. */
export function isSameCloneRemote(left: string, right: string): boolean {
  const scheme = httpScheme(left)
  const keepPort = scheme !== null && scheme === httpScheme(right)
  const key = normalizeGitRemoteUrl(left, { keepPort })
  return key !== null && key === normalizeGitRemoteUrl(right, { keepPort })
}

export function normalizeGitRemoteUrl(
  remoteUrl: string,
  { keepPort = false }: { keepPort?: boolean } = {}
): string | null {
  const trimmed = remoteUrl.trim()
  if (!trimmed) {
    return null
  }
  if (isLocalFilesystemRemote(trimmed)) {
    return null
  }

  const scpMatch = trimmed.includes('://')
    ? null
    : /^([^@\s:]+@)?(\[[^\]\s]+\]|[^:\s]+):(.+)$/.exec(trimmed)
  if (scpMatch) {
    const host = normalizeRemoteHost(unwrapBracketedScpHost(scpMatch[2] ?? ''))
    const path = normalizeRemotePath(scpMatch[3] ?? '')
    return host && path ? `${host}/${path}` : null
  }

  try {
    const parsed = new URL(trimmed)
    const host = normalizeRemoteHost(keepPort ? parsed.host : parsed.hostname)
    const path = normalizeRemotePath(parsed.pathname)
    return host && path ? `${host}/${path}` : null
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
