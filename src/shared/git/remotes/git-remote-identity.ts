import {
  isUnresolvedSshHostAlias,
  normalizeBitbucketRemoteHost,
  normalizeForgeWebHost
} from './git-remote-host-alias'
import { decodeURIComponentOrOriginal } from '../../text/lenient-uri-decoding'

export type GitRemoteIdentity = {
  canonicalKey: string
  remoteName: string
  remoteUrl: string
  /** Set when an SSH remote's web UI is not at `https://<host>`, or confirms a dotless host. */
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

/** Git also accepts `[host]`, `[host:port]`, and `[user@host:port]`; every form gets the key of its ssh:// URL. */
export function unwrapBracketedScpHost(host: string): string {
  if (!host.startsWith('[')) {
    return host
  }
  const withoutUser = host.replace(/^\[[^@\s:/\\]+@/, '[')
  try {
    return new URL(`ssh://${withoutUser}`).hostname
  } catch {
    return withoutUser.replace(/^\[|(?::\d+)?\]$/g, '')
  }
}

type ParsedScpRemote = {
  user: string | null
  host: string
  port?: number
  path: string
}

function parseBracketedScpHostAndPort(inner: string): { host: string; port?: number } | null {
  if (!inner.includes(':')) {
    return { host: inner }
  }
  try {
    const parsed = new URL(`ssh://[${inner}]`)
    if (parsed.hostname.startsWith('[')) {
      return { host: parsed.hostname }
    }
  } catch {
    // Non-IPv6 bracketed authorities carry `host:port`, such as `[ssh.github.com:443]`.
  }
  // URL rejects IPv6 zone ids, such as `[fe80::1%en0]`, which git passes to ssh.
  if (/^[\da-f:.]+%/i.test(inner)) {
    return { host: inner }
  }
  const portMatch = /^([^:\s/\\]+):(\d+)$/.exec(inner)
  if (!portMatch) {
    return null
  }
  const port = Number(portMatch[2])
  return port >= 1 && port <= 65_535 ? { host: portMatch[1], port } : null
}

/** Parses Git's SCP-like SSH remotes, including bracketed `[host:port]`, `[user@host:port]`, and IPv6 `[addr]` forms. */
export function parseScpRemoteUrl(
  remoteUrl: string,
  { allowSpacesInPath = false }: { allowSpacesInPath?: boolean } = {}
): ParsedScpRemote | null {
  const trimmed = remoteUrl.trim()
  if (!trimmed || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || isLocalFilesystemRemote(trimmed)) {
    return null
  }
  const bracketedUser = /^([^\s:/[\]]+)@\[([^\]\s/\\]+)\]:(?!\/\/|:)(.+)$/.exec(trimmed)
  const bracketed = bracketedUser
    ? null
    : /^\[(?:([^\s:/[\]]+)@)?([^@\]\s/\\]+)\]:(?!\/\/|:)(.+)$/.exec(trimmed)
  let user: string | null
  let host: string
  let port: number | undefined
  let path: string
  if (bracketedUser || bracketed) {
    const match = (bracketedUser ?? bracketed)!
    const parsed = parseBracketedScpHostAndPort(match[2])
    if (!parsed) {
      return null
    }
    user = match[1] ?? null
    host = parsed.host
    port = parsed.port
    path = match[3]
  } else {
    const plain = /^(?:([^\s:/[\]]+)@)?([^@[\s:/\\]+):(?!\/\/|:)(.+)$/.exec(trimmed)
    if (!plain) {
      return null
    }
    user = plain[1] ?? null
    host = plain[2]
    path = plain[3]
  }
  if (!allowSpacesInPath && /\s/.test(path)) {
    return null
  }
  return { user, host, ...(port !== undefined ? { port } : {}), path }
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

const sshOver443Hosts = new Set(['ssh.github.com', 'altssh.gitlab.com', 'altssh.bitbucket.org'])

// Public SSH aliases identify the forge's default web endpoint only.
function cloneAliasKey(url: string, key: string): string | null {
  if (httpScheme(url)) {
    // Why: www.github.com and www.bitbucket.org serve the same repositories; clone accepts both spellings.
    return (
      normalizeGitRemoteUrl(url, { keepPort: true })?.replace(
        /^www\.(?=(?:github\.com|bitbucket\.org)\/)/,
        ''
      ) ?? null
    )
  }
  const ssh = /^(?:ssh|git\+ssh|ssh\+git):\/\//i.test(url.trim())
    ? new URL(url.trim())
    : parseScpRemoteUrl(url, { allowSpacesInPath: true })
  if (!ssh) {
    return null
  }
  const host = 'hostname' in ssh ? ssh.hostname : ssh.host
  if (ssh.port && Number(ssh.port) !== 443 && sshOver443Hosts.has(host.toLowerCase())) {
    return null
  }
  return key.replace(/^[^/]+/, normalizeForgeWebHost)
}

// Only these hosts are known to ignore case; a self-hosted server can hold Team/App and team/app.
function foldForgePathCase(key: string): string {
  return /^(?:github\.com|gitlab\.com|bitbucket\.org)\//.test(key) ? key.toLowerCase() : key
}

export function isSameCloneRemote(left: string, right: string): boolean {
  // One server can use different ports for SSH, HTTP and HTTPS.
  const scheme = httpScheme(left)
  const keepPort = scheme !== null && scheme === httpScheme(right)
  const leftKey = normalizeGitRemoteUrl(left, { keepPort })
  const rightKey = normalizeGitRemoteUrl(right, { keepPort })
  if (!leftKey || !rightKey) {
    return false
  }
  if (foldForgePathCase(leftKey) === foldForgePathCase(rightKey)) {
    return true
  }

  const leftAlias = cloneAliasKey(left, leftKey)
  const rightAlias = cloneAliasKey(right, rightKey)
  return (
    leftAlias !== null &&
    rightAlias !== null &&
    foldForgePathCase(leftAlias) === foldForgePathCase(rightAlias)
  )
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

  const scp = parseScpRemoteUrl(trimmed, { allowSpacesInPath: true })
  if (scp) {
    const host = normalizeRemoteHost(scp.host)
    const path = normalizeRemotePath(scp.path)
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

export function deriveGitRemoteIdentities(stdout: string): GitRemoteIdentity[] {
  return networkRemotesInPrimaryOrder(stdout).map(({ canonicalKey, name, url }) => ({
    canonicalKey,
    remoteName: name,
    remoteUrl: url
  }))
}

export function deriveGitRemoteIdentity(stdout: string): GitRemoteIdentity | null {
  return deriveGitRemoteIdentities(stdout)[0] ?? null
}

/** The remote that plays origin's role when origin is missing or a local path, picked as project identity picks it. */
export function deriveOriginStandInRemoteName(stdout: string): string | null {
  const selected = networkRemotesInPrimaryOrder(stdout).find((entry) => entry.name !== 'upstream')
  return selected && selected.name !== 'origin' ? selected.name : null
}
