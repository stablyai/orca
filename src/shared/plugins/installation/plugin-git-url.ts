/** Single parser and validator for plugin Git remote URLs, shared by identity checks and Git argv builders. */

declare const pluginGitRemoteUrlBrand: unique symbol

/** A plugin Git URL validated against WHATWG-vs-Git/libcurl/SSH parser differentials. */
export type PluginGitRemoteUrl = string & { readonly [pluginGitRemoteUrlBrand]: true }

export type ParsedPluginGitUrl = {
  protocol: 'https' | 'ssh'
  syntax: 'url' | 'scp'
  /** Safe URL string to pass directly to `git`. */
  gitUrl: PluginGitRemoteUrl
  /** Raw username for `ssh://` or SCP; empty for `https://`. */
  username: string
  /** Percent-decoded username for `ssh://`, raw username for SCP; empty for `https://`. */
  decodedUsername: string
  /** Lowercased host (bracketed normalized IPv6, e.g. `[::1]`). */
  host: string
  /** Explicit non-default port (`''` for `https` `:443` and SCP; explicit port for `ssh://`). */
  port: string
  /** URL pathname (`/...`) or raw SCP path. */
  rawPath: string
  /** Decoded non-empty path segments, verified free of `.`, `..`, `/`, `\`, and control chars. */
  segments: readonly string[]
}

const NON_SPACE_WHITESPACE_PATTERN = /[^\S ]/
const IPV6_HOST_PORT_PATTERN = /^(\[[0-9A-Fa-f:.]+\])(?::([1-9]\d{0,4}))?$/
const ASCII_HOST_PORT_PATTERN = /^([A-Za-z0-9._-]+)(?::([1-9]\d{0,4}))?$/
const SCP_IPV6_HOST_PATTERN = /^(\[[0-9A-Fa-f:.]+\]):(.+)$/
const SCP_ASCII_HOST_PATTERN = /^([A-Za-z0-9._-]+):(.+)$/
const UNSAFE_SSH_DECODED_USER_PATTERN = /[\s/\\:[\]?#]/
const UNSAFE_SCP_USER_PATTERN = /[\s/\\:[\]@?#]/
const SCP_ENCODED_DOT_SEGMENT_PATTERN = /^(?:\.|%2e){1,2}$/i
const SCP_ENCODED_DANGEROUS_PATTERN = /%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i

export function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function brandGitRemoteUrl(url: string): PluginGitRemoteUrl {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsePluginGitUrl is the sole constructor for branded PluginGitRemoteUrl values.
  return url as PluginGitRemoteUrl
}

function decodePercentStrict(value: string): string | null {
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === '%') {
      if (i + 2 >= value.length || !/^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
        return null
      }
      i += 2
    }
  }
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function isValidPort(port: string): boolean {
  if (!port) {
    return true
  }
  const parsed = Number(port)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65_535
}

function isSafeAsciiHostname(host: string): boolean {
  return host.length > 0 && !host.startsWith('-') && !host.startsWith('.') && !host.includes('..')
}

function parseExplicitSchemeUrl(
  trimmed: string,
  protocol: 'https' | 'ssh'
): ParsedPluginGitUrl | null {
  const rest = trimmed.slice(protocol.length + 3)
  const slashIndex = rest.indexOf('/')
  if (protocol === 'ssh' && slashIndex <= 0) {
    return null
  }
  if (protocol === 'https' && slashIndex === 0) {
    return null
  }

  const rawAuthority = slashIndex === -1 ? rest : rest.slice(0, slashIndex)
  const rawPath = slashIndex === -1 ? '/' : rest.slice(slashIndex)
  if (!rawAuthority) {
    return null
  }

  let rawUser = ''
  let decodedUser = ''
  let rawHostPort = rawAuthority

  if (protocol === 'https') {
    if (rawAuthority.includes('@')) {
      return null
    }
  } else {
    const firstAt = rawAuthority.indexOf('@')
    if (firstAt !== -1) {
      if (rawAuthority.includes('@', firstAt + 1)) {
        return null
      }
      rawUser = rawAuthority.slice(0, firstAt)
      rawHostPort = rawAuthority.slice(firstAt + 1)
      if (!rawUser || rawUser.includes(':') || /\s/.test(rawUser)) {
        return null
      }
      const decoded = decodePercentStrict(rawUser)
      if (
        !decoded ||
        decoded.startsWith('-') ||
        hasAsciiControlChar(decoded) ||
        UNSAFE_SSH_DECODED_USER_PATTERN.test(decoded)
      ) {
        return null
      }
      decodedUser = decoded
    }
  }

  if (!rawHostPort || rawHostPort.includes('%')) {
    return null
  }
  const ipv6Match = IPV6_HOST_PORT_PATTERN.exec(rawHostPort)
  const asciiMatch = ipv6Match ? null : ASCII_HOST_PORT_PATTERN.exec(rawHostPort)
  const hostMatch = ipv6Match ?? asciiMatch
  if (!hostMatch) {
    return null
  }
  const rawHost = hostMatch[1]!
  const rawPort = hostMatch[2] ?? ''
  if (!isValidPort(rawPort)) {
    return null
  }
  if (!ipv6Match && !isSafeAsciiHostname(rawHost)) {
    return null
  }

  if (protocol === 'https' ? /\s/.test(rawPath) : NON_SPACE_WHITESPACE_PATTERN.test(rawPath)) {
    return null
  }
  const decodedRawPath = decodePercentStrict(rawPath)
  if (decodedRawPath === null) {
    return null
  }
  const segments: string[] = []
  for (const part of rawPath.split('/')) {
    if (!part) {
      continue
    }
    const decoded = decodePercentStrict(part)
    if (
      decoded === null ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      hasAsciiControlChar(decoded) ||
      NON_SPACE_WHITESPACE_PATTERN.test(decoded)
    ) {
      return null
    }
    segments.push(decoded)
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (
    parsed.protocol !== `${protocol}:` ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (protocol === 'https' ? parsed.username !== '' : parsed.username !== rawUser)
  ) {
    return null
  }
  const expectedPort = protocol === 'https' && rawPort === '443' ? '' : rawPort
  if (parsed.port !== expectedPort) {
    return null
  }
  if (ipv6Match) {
    if (!parsed.hostname.startsWith('[') || !parsed.hostname.endsWith(']')) {
      return null
    }
  } else if (parsed.hostname.toLowerCase() !== rawHost.toLowerCase()) {
    return null
  }
  const decodedParsedPathname = decodePercentStrict(parsed.pathname)
  if (decodedParsedPathname === null || decodedParsedPathname !== decodedRawPath) {
    return null
  }

  return {
    protocol,
    syntax: 'url',
    gitUrl: brandGitRemoteUrl(trimmed),
    username: rawUser,
    decodedUsername: decodedUser,
    host: parsed.hostname.toLowerCase(),
    port: parsed.port,
    rawPath: parsed.pathname,
    segments
  }
}

function parseScpUrl(trimmed: string): ParsedPluginGitUrl | null {
  if (trimmed.includes('://') || NON_SPACE_WHITESPACE_PATTERN.test(trimmed)) {
    return null
  }
  const atIndex = trimmed.indexOf('@')
  if (atIndex <= 0) {
    return null
  }
  const rawUser = trimmed.slice(0, atIndex)
  if (rawUser.startsWith('-') || UNSAFE_SCP_USER_PATTERN.test(rawUser)) {
    return null
  }
  const afterAt = trimmed.slice(atIndex + 1)
  const ipv6Match = SCP_IPV6_HOST_PATTERN.exec(afterAt)
  const asciiMatch = ipv6Match ? null : SCP_ASCII_HOST_PATTERN.exec(afterAt)
  const hostMatch = ipv6Match ?? asciiMatch
  if (!hostMatch) {
    return null
  }
  const rawHost = hostMatch[1]!
  const rawPath = hostMatch[2]!
  if (!rawPath) {
    return null
  }
  let normalizedHost: string
  if (ipv6Match) {
    try {
      const checked = new URL(`ssh://git@${rawHost}/x`)
      if (!checked.hostname.startsWith('[') || !checked.hostname.endsWith(']')) {
        return null
      }
      normalizedHost = checked.hostname.toLowerCase()
    } catch {
      return null
    }
  } else {
    if (!isSafeAsciiHostname(rawHost)) {
      return null
    }
    normalizedHost = rawHost.toLowerCase()
  }

  const segments: string[] = []
  for (const part of rawPath.split('/')) {
    if (!part) {
      continue
    }
    if (SCP_ENCODED_DOT_SEGMENT_PATTERN.test(part) || SCP_ENCODED_DANGEROUS_PATTERN.test(part)) {
      return null
    }
    segments.push(part)
  }

  return {
    protocol: 'ssh',
    syntax: 'scp',
    gitUrl: brandGitRemoteUrl(trimmed),
    username: rawUser,
    decodedUsername: rawUser,
    host: normalizedHost,
    port: '',
    rawPath,
    segments
  }
}

/** Parses and validates a plugin Git remote URL without WHATWG-vs-Git/SSH authority or path divergence. */
export function parsePluginGitUrl(raw: string): ParsedPluginGitUrl | null {
  if (hasAsciiControlChar(raw)) {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\\') || trimmed.includes('?') || trimmed.includes('#')) {
    return null
  }
  if (/^https:\/\//i.test(trimmed)) {
    return parseExplicitSchemeUrl(trimmed, 'https')
  }
  if (/^ssh:\/\//i.test(trimmed)) {
    return parseExplicitSchemeUrl(trimmed, 'ssh')
  }
  return parseScpUrl(trimmed)
}

export function isSafePluginGitUrl(value: string): boolean {
  return parsePluginGitUrl(value) !== null
}
