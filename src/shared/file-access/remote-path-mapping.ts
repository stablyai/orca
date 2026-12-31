import {
  canonicalExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { isCaseInsensitiveRuntimeRoot } from './cross-platform-path'
import { isRecord } from '../validation/record'

export const REMOTE_PATH_MAPPINGS_MAX = 64

export type RemotePathMapping = {
  id: string
  /** Canonical remote execution host ID (`runtime:<id>` or `ssh:<id>`), never `'local'`. */
  hostId: ExecutionHostId
  /** Absolute path prefix on the remote host (e.g., `G:\My Drive` or `/Users/alice/Drive`). */
  hostPrefix: string
  /** Absolute path prefix on this client computer (e.g., `/Users/me/Library/CloudStorage/...`). */
  localPrefix: string
  /** When true, clicking a matching link opens the local copy directly if it exists on this computer. */
  openLocallyByDefault?: boolean
}

export type RemotePathMappingSettings = {
  /** Client-local mappings from remote host folder prefixes to local synced copies on this computer. */
  remotePathMappings?: RemotePathMapping[]
}

export type ResolvedRemotePathMapping = {
  mapping: RemotePathMapping
  localPath: string
  localPrefix: string
  relativeSegments: readonly string[]
}

type ParsedPathKind = 'windows-drive' | 'windows-unc' | 'posix'

type ParsedAbsolutePath = {
  kind: ParsedPathKind
  /** Canonical root key for comparison (e.g., `g:`, `//server/share`, or `/`). */
  rootKey: string
  /** Normalized root text for joining local paths (e.g., `G:\`, `\\server\share`, or `/`). */
  rootDisplay: string
  caseInsensitive: boolean
  segments: readonly string[]
}

const WINDOWS_DRIVE_PREFIX_RE = /^([A-Za-z]):[\\/]([\s\S]*)$/
const WINDOWS_UNC_PREFIX_RE = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(?:[\\/]([\s\S]*))?$/
const WINDOWS_DEVICE_NAMESPACE_RE = /^(?:\\\\|\/\/)[?.](?:[\\/]|$)/
const EMBEDDED_WINDOWS_DRIVE_RE = /^[A-Za-z]:/

function hasUnsafeControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function isSafeRelativeSegment(segment: string, allowBackslashSplit: boolean): boolean {
  if (!segment || segment === '.' || segment === '..') {
    return false
  }
  if (segment.includes('\0') || EMBEDDED_WINDOWS_DRIVE_RE.test(segment)) {
    return false
  }
  // Reject literal backslashes in POSIX relative segments so a POSIX host path cannot smuggle Windows separators.
  if (!allowBackslashSplit && segment.includes('\\')) {
    return false
  }
  return !segment.includes('/') && !segment.includes('\\')
}

function parseRawAbsolutePath(rawValue: string): ParsedAbsolutePath | null {
  if (!rawValue || rawValue.includes('\0') || WINDOWS_DEVICE_NAMESPACE_RE.test(rawValue)) {
    return null
  }

  const driveMatch = WINDOWS_DRIVE_PREFIX_RE.exec(rawValue)
  if (driveMatch) {
    const drive = driveMatch[1]!
    const rest = driveMatch[2] ?? ''
    const rawParts = rest.split(/[\\/]+/)
    const segments: string[] = []
    for (const part of rawParts) {
      if (!part) {
        continue
      }
      if (!isSafeRelativeSegment(part, true)) {
        return null
      }
      segments.push(part)
    }
    return {
      kind: 'windows-drive',
      rootKey: `${drive.toLowerCase()}:`,
      rootDisplay: `${drive.toUpperCase()}:\\`,
      caseInsensitive: true,
      segments
    }
  }

  const uncMatch = WINDOWS_UNC_PREFIX_RE.exec(rawValue)
  if (uncMatch) {
    const server = uncMatch[1]!
    const share = uncMatch[2]!
    if (server === '.' || server === '..' || share === '.' || share === '..') {
      return null
    }
    const rest = uncMatch[3] ?? ''
    const rawParts = rest.split(/[\\/]+/)
    const segments: string[] = []
    for (const part of rawParts) {
      if (!part) {
        continue
      }
      if (!isSafeRelativeSegment(part, true)) {
        return null
      }
      segments.push(part)
    }
    const canonicalUnc = `\\\\${server}\\${share}`
    return {
      kind: 'windows-unc',
      rootKey: `//${server.toLowerCase()}/${share.toLowerCase()}`,
      rootDisplay: canonicalUnc,
      caseInsensitive: isCaseInsensitiveRuntimeRoot(canonicalUnc),
      segments
    }
  }

  if (rawValue.startsWith('/') && !rawValue.startsWith('//')) {
    const rest = rawValue.slice(1)
    const rawParts = rest.split(/\/+/)
    const segments: string[] = []
    for (const part of rawParts) {
      if (!part) {
        continue
      }
      if (!isSafeRelativeSegment(part, false)) {
        return null
      }
      segments.push(part)
    }
    return {
      kind: 'posix',
      rootKey: '/',
      rootDisplay: '/',
      caseInsensitive: false,
      segments
    }
  }

  return null
}

function formatParsedPath(
  parsed: ParsedAbsolutePath,
  extraSegments: readonly string[] = []
): string {
  const allSegments =
    extraSegments.length > 0 ? [...parsed.segments, ...extraSegments] : parsed.segments
  if (parsed.kind === 'windows-drive') {
    return allSegments.length === 0
      ? parsed.rootDisplay
      : `${parsed.rootDisplay}${allSegments.join('\\')}`
  }
  if (parsed.kind === 'windows-unc') {
    return allSegments.length === 0
      ? parsed.rootDisplay
      : `${parsed.rootDisplay}\\${allSegments.join('\\')}`
  }
  return allSegments.length === 0 ? '/' : `/${allSegments.join('/')}`
}

function compareSegmentKey(segment: string, caseInsensitive: boolean): string {
  // Preserve distinct POSIX Unicode codepoints (e.g., NFC vs NFD) instead of collapsing them.
  return caseInsensitive ? segment.toLowerCase() : segment
}

function matchHostPrefix(
  prefix: ParsedAbsolutePath,
  target: ParsedAbsolutePath
): readonly string[] | null {
  if (prefix.kind !== target.kind || prefix.rootKey !== target.rootKey) {
    return null
  }
  if (target.segments.length < prefix.segments.length) {
    return null
  }
  for (let index = 0; index < prefix.segments.length; index += 1) {
    const prefixKey = compareSegmentKey(prefix.segments[index]!, prefix.caseInsensitive)
    const targetKey = compareSegmentKey(target.segments[index]!, prefix.caseInsensitive)
    if (prefixKey !== targetKey) {
      return null
    }
  }
  return target.segments.slice(prefix.segments.length)
}

export function isValidRemotePathMappingHostId(value: unknown): value is ExecutionHostId {
  if (typeof value !== 'string') {
    return false
  }
  const parsed = parseRoutableExecutionHostId(value)
  return parsed !== null && parsed.kind !== 'local'
}

export function isValidRemotePathPrefix(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  // Preserve leading/trailing whitespace on valid POSIX directory names; reject blank-only values.
  if (value.trim().length === 0 || hasUnsafeControlChars(value)) {
    return false
  }
  return parseRawAbsolutePath(value) !== null
}

function normalizeCleanPrefix(value: string): string | null {
  if (value.trim().length === 0 || hasUnsafeControlChars(value)) {
    return null
  }
  const parsed = parseRawAbsolutePath(value)
  return parsed ? formatParsedPath(parsed) : null
}

export function isValidRemotePathMapping(value: unknown): value is RemotePathMapping {
  if (!isRecord(value)) {
    return false
  }
  for (const key of Object.keys(value)) {
    if (
      key !== 'id' &&
      key !== 'hostId' &&
      key !== 'hostPrefix' &&
      key !== 'localPrefix' &&
      key !== 'openLocallyByDefault'
    ) {
      return false
    }
  }
  return (
    typeof value.id === 'string' &&
    value.id.trim().length > 0 &&
    isValidRemotePathMappingHostId(value.hostId) &&
    isValidRemotePathPrefix(value.hostPrefix) &&
    isValidRemotePathPrefix(value.localPrefix) &&
    (value.openLocallyByDefault === undefined || typeof value.openLocallyByDefault === 'boolean')
  )
}

export function normalizeRemotePathMappings(value: unknown): RemotePathMapping[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seenIds = new Set<string>()
  const normalized: RemotePathMapping[] = []
  for (const entry of value) {
    if (normalized.length >= REMOTE_PATH_MAPPINGS_MAX) {
      break
    }
    if (!isRecord(entry)) {
      continue
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!id || seenIds.has(id) || !isValidRemotePathMappingHostId(entry.hostId)) {
      continue
    }
    const canonicalHostId = canonicalExecutionHostId(entry.hostId)
    const hostPrefix =
      typeof entry.hostPrefix === 'string' ? normalizeCleanPrefix(entry.hostPrefix) : null
    const localPrefix =
      typeof entry.localPrefix === 'string' ? normalizeCleanPrefix(entry.localPrefix) : null
    if (!canonicalHostId || !hostPrefix || !localPrefix) {
      continue
    }
    seenIds.add(id)
    normalized.push({
      id,
      hostId: canonicalHostId,
      hostPrefix,
      localPrefix,
      ...(entry.openLocallyByDefault === true ? { openLocallyByDefault: true } : {})
    })
  }
  return normalized.length > 0 ? normalized : undefined
}

export function hasRemotePathMappingForHost(
  mappings: readonly RemotePathMapping[] | null | undefined,
  hostId: string | null | undefined,
  options?: { defaultOnly?: boolean }
): boolean {
  if (!mappings || mappings.length === 0 || !isValidRemotePathMappingHostId(hostId)) {
    return false
  }
  const canonicalHostId = canonicalExecutionHostId(hostId)
  if (!canonicalHostId) {
    return false
  }
  const requireDefault = options?.defaultOnly === true
  return mappings.some(
    (mapping) =>
      isValidRemotePathMappingHostId(mapping.hostId) &&
      canonicalExecutionHostId(mapping.hostId) === canonicalHostId &&
      (!requireDefault || mapping.openLocallyByDefault === true)
  )
}

/**
 * Pure resolver: maps a remote host file path to a local client path strictly under a user-configured
 * mapping for `hostId`. Longest matching path-segment prefix wins; local/unresolved hosts and unsafe
 * traversal segments always return null.
 */
export function resolveRemotePathMapping({
  mappings,
  hostId,
  remotePath
}: {
  mappings: readonly RemotePathMapping[] | null | undefined
  hostId: string | null | undefined
  remotePath: string | null | undefined
}): ResolvedRemotePathMapping | null {
  if (!mappings || mappings.length === 0 || !remotePath || hasUnsafeControlChars(remotePath)) {
    return null
  }
  if (!isValidRemotePathMappingHostId(hostId)) {
    return null
  }
  const canonicalHostId = canonicalExecutionHostId(hostId)
  if (!canonicalHostId) {
    return null
  }
  const parsedRemote = parseRawAbsolutePath(remotePath)
  if (!parsedRemote) {
    return null
  }

  let best:
    | {
        mapping: RemotePathMapping
        parsedLocalPrefix: ParsedAbsolutePath
        relativeSegments: readonly string[]
        matchedSegmentCount: number
      }
    | undefined

  for (const mapping of mappings) {
    if (!isValidRemotePathMappingHostId(mapping.hostId)) {
      continue
    }
    if (canonicalExecutionHostId(mapping.hostId) !== canonicalHostId) {
      continue
    }
    const parsedHostPrefix = parseRawAbsolutePath(mapping.hostPrefix)
    const parsedLocalPrefix = parseRawAbsolutePath(mapping.localPrefix)
    if (!parsedHostPrefix || !parsedLocalPrefix) {
      continue
    }
    const relativeSegments = matchHostPrefix(parsedHostPrefix, parsedRemote)
    if (relativeSegments === null) {
      continue
    }
    const matchedSegmentCount = parsedHostPrefix.segments.length
    if (best === undefined || matchedSegmentCount > best.matchedSegmentCount) {
      best = { mapping, parsedLocalPrefix, relativeSegments, matchedSegmentCount }
    }
  }

  if (!best) {
    return null
  }

  const localPrefix = formatParsedPath(best.parsedLocalPrefix)
  const localPath = formatParsedPath(best.parsedLocalPrefix, best.relativeSegments)
  return {
    mapping: best.mapping,
    localPath,
    localPrefix,
    relativeSegments: best.relativeSegments
  }
}
