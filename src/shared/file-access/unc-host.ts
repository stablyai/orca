import { parseWslUncPath } from './wsl-paths'

export type UncHostConfirmDecision = 'allow-once' | 'always-allow' | 'cancel'

export type UncHostGlobalSettings = {
  /** Windows UNC share hosts the user explicitly chose "Always allow" for when opening links. */
  allowedUncHosts?: string[]
}

const INVISIBLE_OR_CONTROL_CHAR = /\p{Cc}|\p{Cf}/u

function hasInvalidUncHostChar(value: string): boolean {
  if (INVISIBLE_OR_CONTROL_CHAR.test(value)) {
    return true
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    // Reject control chars, whitespace, path separators, and URL delimiter/encoding chars (#, %, ?).
    if (
      code <= 0x20 ||
      code === 0x23 ||
      code === 0x25 ||
      code === 0x3f ||
      code === 0x7f ||
      code === 0x2f ||
      code === 0x5c
    ) {
      return true
    }
  }
  return false
}

/**
 * Canonicalize a Windows UNC host into one exact string shared by both consent-dialog display
 * and approval-key matching so the approved host can never diverge from what the user saw.
 */
function canonicalizeUncHost(host: string): string {
  const normalized = host.normalize('NFKC').trim()
  if (!normalized || normalized.startsWith('@') || hasInvalidUncHostChar(normalized)) {
    return ''
  }
  const bareHost = normalized.split('@')[0] ?? normalized
  try {
    const parsed = new URL(`http://${bareHost}`)
    // Only substitute punycode when the entire bare host parsed strictly as a bare hostname.
    if (
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      parsed.hostname.includes('%')
    ) {
      return normalized
    }
    const suffix = normalized.slice(bareHost.length)
    return `${parsed.hostname}${suffix}`
  } catch {
    return normalized
  }
}

/** Normalize a Windows UNC host for case-insensitive, Unicode-canonical comparison. */
export function normalizeUncHostKey(host: string): string {
  return canonicalizeUncHost(host).toLowerCase()
}

/** Format a UNC host safely for UI confirmation dialogs (matches the canonical approval key). */
export function formatUncHostForDisplay(host: string): string {
  return canonicalizeUncHost(host)
}

export function normalizeAllowedUncHosts(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue
    }
    const key = normalizeUncHostKey(entry)
    if (key && !seen.has(key)) {
      seen.add(key)
      normalized.push(key)
    }
  }
  return normalized.length > 0 ? normalized : undefined
}

/** True for Windows NT device-namespace paths (`\\?\...`, `\\.\...`, including repeated leading separators). */
export function isWindowsDeviceNamespacePath(filePath: string): boolean {
  if (!filePath) {
    return false
  }
  return /^\\\\+[?.]\\/.test(filePath.replace(/\//g, '\\'))
}

function extractDeviceNamespaceUncHost(normalized: string): string | null {
  const deviceMatch = /^\\\\+[?.]\\+(.+)$/.exec(normalized)
  if (!deviceMatch) {
    return null
  }
  let rest = deviceMatch[1] ?? ''
  // Unwrap repeated GLOBALROOT and NT ?? object-directory prefixes.
  while (true) {
    const unwrapped = /^(?:GLOBALROOT|\?\?)\\+(.+)$/i.exec(rest)
    if (!unwrapped) {
      break
    }
    rest = unwrapped[1] ?? ''
  }
  const uncMatch = /^UNC\\+([^\\]+)(?:\\|$)/i.exec(rest)
  if (uncMatch) {
    const host = uncMatch[1]?.trim() ?? ''
    if (!host || parseWslUncPath(`\\\\${host}\\x`) !== null) {
      return null
    }
    return host
  }
  // MUP / LanmanRedirector / WebDavRedirector / RdpDr device paths reach remote shares directly.
  const redirectorMatch =
    /^Device\\+(?:Mup|LanmanRedirector|WebDavRedirector|Unc|RdpDr)\\+(.+)$/i.exec(rest)
  if (!redirectorMatch) {
    return null
  }
  for (const segment of (redirectorMatch[1] ?? '').split(/\\+/)) {
    const trimmed = segment.trim()
    if (!trimmed || trimmed.startsWith(';')) {
      continue
    }
    return parseWslUncPath(`\\\\${trimmed}\\x`) !== null ? null : trimmed
  }
  return null
}

/**
 * Extract the remote server host from a Windows UNC / WebDAV share path (`\\host\share`,
 * `//host/share`, `\\?\UNC\host\share`, `\\?\GLOBALROOT\Device\Mup\host\share`, `\\host@SSL\share`),
 * or null for non-UNC and WSL paths.
 */
export function extractUncShareHost(filePath: string): string | null {
  if (!filePath || parseWslUncPath(filePath) !== null) {
    return null
  }
  const normalized = filePath.replace(/\//g, '\\')
  if (/^\\\\+[?.]\\/.test(normalized)) {
    return extractDeviceNamespaceUncHost(normalized)
  }
  // Preserve pure POSIX multi-slash local paths (`///etc/passwd`); Windows backslash/mixed forms stay UNC.
  if (/^\/{3,}/.test(filePath) && !filePath.includes('\\')) {
    return null
  }
  const match = /^\\\\+([^\\]+)(?:\\|$)/.exec(normalized)
  const host = match?.[1]?.trim() ?? ''
  return host || null
}

export function isSameUncHost(
  left: string | null | undefined,
  right: string | null | undefined
): boolean {
  if (!left || !right) {
    return false
  }
  const leftKey = normalizeUncHostKey(left)
  return leftKey !== '' && leftKey === normalizeUncHostKey(right)
}
