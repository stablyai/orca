// Matches linked `file:` refs on a bot item against open child git worktrees in Orca's registry.
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  foldDarwinPrivateTmp,
  isPosixAbsolutePath,
  isRuntimePathAbsolute,
  normalizeRuntimePathForLocalPlatform,
  resolveRuntimePath
} from '../../file-access/cross-platform-path'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { isFolderWorkspaceInstanceId } from '../../worktree/id'
import type { BotItemLinkView } from './bot-items'

export type BotItemRegisteredWorktree = {
  id: string
  path: string
  branch?: string | null
  displayName?: string | null
  isMainWorktree?: boolean
  /** Host-confirmed missing/prunable Git checkout; excluded without local filesystem probes. */
  prunable?: boolean
  workspaceKind?: 'git' | 'folder-workspace'
  hostId?: string | null
}

export type BotItemOpenWorktree = {
  ref: string
  worktreeId: string
  path: string
  branch: string | null
  displayName: string | null
  hostId: string | null
}

export type ParsedBotItemFileLinkRef = {
  hostId: ExecutionHostId
  pathKey: string
  /** Optional once-decoded fallback for legacy forward-slash UNC rows stored before URI decoding. */
  legacyDecodedPathKey?: string
}

const HOST_QUALIFIED_FILE_REF_RE = /^((?:ssh|runtime):[^:/\\]+):(.+)$/
const PERCENT_ESCAPE_RE = /%[0-9A-Fa-f]{2}/

function defaultLocalPlatform(): NodeJS.Platform {
  return typeof process !== 'undefined' ? process.platform : 'linux'
}

function safeDecodeUriPath(value: string): string {
  if (!value.includes('%')) {
    return value
  }
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function stripLeadingWindowsDriveSlash(pathValue: string): string {
  return /^\/[A-Za-z]:[\\/]/.test(pathValue) ? pathValue.slice(1) : pathValue
}

function encodeUriPathSegments(pathValue: string): string {
  return pathValue
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

/**
 * Decodes a `file://...` URI once into a plain filesystem path (POSIX, Windows drive, or UNC/WSL)
 * so URI percent-encoding is resolved at ingestion without ever rewriting literal `%` in plain paths.
 */
export function canonicalizeBotItemFileUrl(rawUrl: string): string | null {
  const startTrimmed = rawUrl.trimStart()
  if (!/^file:\/\//i.test(startTrimmed)) {
    return null
  }
  const rest = startTrimmed.slice('file://'.length)
  if (!rest) {
    return null
  }
  if (rest.startsWith('/')) {
    // Collapse redundant leading slashes so `file://///tmp/...` never stays `///...` and gets double-decoded as legacy.
    const collapsed = `/${rest.replace(/^\/+/, '')}`
    return stripLeadingWindowsDriveSlash(safeDecodeUriPath(collapsed))
  }
  if (/^localhost(?:\/|$)/i.test(rest)) {
    const rawPathPart = rest.slice('localhost'.length) || '/'
    const collapsed = `/${rawPathPart.replace(/^\/+/, '')}`
    return stripLeadingWindowsDriveSlash(safeDecodeUriPath(collapsed))
  }
  const slashIndex = rest.indexOf('/')
  if (slashIndex <= 0) {
    return null
  }
  const authority = rest.slice(0, slashIndex)
  const decodedPath = safeDecodeUriPath(rest.slice(slashIndex))
  // Backslash UNC distinguishes newly decoded URI writes from legacy raw `//host/...` URI bodies.
  return `\\\\${authority}${decodedPath.replaceAll('/', '\\')}`
}

/**
 * Legacy raw `item_links.ref` forms previously written by `parseItemLink` for `file://...` URLs
 * (`///...`, `//localhost/...`, `//<host>/...`, plus exact `rawLegacyRef` for arbitrary percent escapes)
 * so `item list --link` still finds old rows.
 */
export function legacyFileLinkQueryRefs(canonicalRef: string, rawLegacyRef?: string): string[] {
  if (!canonicalRef || !canonicalRef.trim()) {
    return []
  }
  const refs = new Set<string>()
  const add = (candidate: string | undefined): void => {
    if (candidate && candidate.trim() && candidate !== canonicalRef) {
      refs.add(candidate)
    }
  }
  add(rawLegacyRef)
  if (canonicalRef.startsWith('\\\\')) {
    const slash = canonicalRef.indexOf('\\', 2)
    if (slash > 2) {
      const authority = canonicalRef.slice(2, slash)
      const forwardTail = canonicalRef.slice(slash).replaceAll('\\', '/')
      add(`//${authority}${forwardTail}`)
      add(`//${authority}${encodeUriPathSegments(forwardTail)}`)
    }
  } else if (canonicalRef.startsWith('//') && !canonicalRef.startsWith('///')) {
    const slash = canonicalRef.indexOf('/', 2)
    if (slash > 2) {
      const authority = canonicalRef.slice(2, slash)
      const tail = canonicalRef.slice(slash)
      add(`\\\\${authority}${tail.replaceAll('/', '\\')}`)
      add(`//${authority}${encodeUriPathSegments(tail)}`)
    }
  } else if (canonicalRef.startsWith('/')) {
    const encoded = encodeUriPathSegments(canonicalRef)
    add(`//${canonicalRef}`)
    add(`//${encoded}`)
    add(`//localhost${canonicalRef}`)
    add(`//localhost${encoded}`)
  } else if (/^[A-Za-z]:[\\/]/.test(canonicalRef)) {
    const forward = canonicalRef.replaceAll('\\', '/')
    const encoded = `${forward.slice(0, 2)}${encodeUriPathSegments(forward.slice(2))}`
    add(`///${forward}`)
    add(`///${encoded}`)
    add(`//localhost/${forward}`)
    add(`//localhost/${encoded}`)
  }
  return [...refs]
}

/** Normalizes a plain registered worktree path without URI percent-decoding (preserves literal `%`, POSIX backslashes, and trailing spaces). */
export function normalizeRegisteredWorktreePath(
  rawPath: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  localPlatform: NodeJS.Platform = defaultLocalPlatform()
): string | null {
  if (!rawPath || !rawPath.trim()) {
    return null
  }
  const isPosix = isPosixAbsolutePath(rawPath)
  const isWindowsRoot =
    !isPosix &&
    (/^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith('\\\\') || rawPath.startsWith('//'))
  if (!isPosix && !isWindowsRoot) {
    return null
  }
  const pathFlavor = isPosix ? 'posix' : 'windows'
  if (!isRuntimePathAbsolute(rawPath, pathFlavor)) {
    return null
  }
  const resolved = resolveRuntimePath(rawPath, rawPath, pathFlavor)
  if (pathFlavor === 'windows') {
    return normalizeRuntimePathForLocalPlatform(resolved, 'win32')
  }
  // Preserve Linux and SSH byte/Unicode distinctions; fold macOS NFC and `/private/tmp` only on local darwin.
  const comparisonPlatform: NodeJS.Platform =
    hostId === LOCAL_EXECUTION_HOST_ID ? localPlatform : 'linux'
  const normalized = normalizeRuntimePathForLocalPlatform(resolved, comparisonPlatform)
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? foldDarwinPrivateTmp(normalized, localPlatform)
    : normalized
}

function extractFileLinkCandidate(
  trimmed: string
): { hostId: ExecutionHostId; candidate: string; legacyUncCandidate?: string } | null {
  if (/^file:\/\//i.test(trimmed)) {
    const decoded = canonicalizeBotItemFileUrl(trimmed)
    return decoded ? { hostId: LOCAL_EXECUTION_HOST_ID, candidate: decoded } : null
  }
  const body = /^file:/i.test(trimmed) ? trimmed.slice('file:'.length) : trimmed
  if (!body) {
    return null
  }
  const hostQualified = HOST_QUALIFIED_FILE_REF_RE.exec(body)
  if (hostQualified) {
    const parsedHost = parseExecutionHostId(hostQualified[1])
    return parsedHost ? { hostId: parsedHost.id, candidate: hostQualified[2]! } : null
  }
  if (body.startsWith('///')) {
    return {
      hostId: LOCAL_EXECUTION_HOST_ID,
      candidate: stripLeadingWindowsDriveSlash(safeDecodeUriPath(body.slice(2)))
    }
  }
  if (/^\/\/localhost(?:\/|$)/i.test(body)) {
    const rest = body.slice('//localhost'.length) || '/'
    return {
      hostId: LOCAL_EXECUTION_HOST_ID,
      candidate: stripLeadingWindowsDriveSlash(safeDecodeUriPath(rest))
    }
  }
  // Legacy rows written before URI canonicalization stripped `file:` from `file://host/...` into `//host/...`.
  const legacyUncCandidate =
    body.startsWith('//') && PERCENT_ESCAPE_RE.test(body) ? safeDecodeUriPath(body) : undefined
  return {
    hostId: LOCAL_EXECUTION_HOST_ID,
    candidate: body,
    ...(legacyUncCandidate && legacyUncCandidate !== body ? { legacyUncCandidate } : {})
  }
}

/**
 * Parses a bot-item `file:` ref into its execution host scope and cross-platform path key.
 * Plain paths and `file://localhost/...` / `file:///...` / WSL URIs bind to `'local'`, never SSH twins;
 * explicit `ssh:<target>:/path` or `runtime:<env>:/path` refs bind to that execution host.
 * Relative local refs resolve against `baseDir` (the owning bot's folder) when provided.
 */
export function parseBotItemFileLinkRef(
  rawRef: string,
  localPlatform: NodeJS.Platform = defaultLocalPlatform(),
  baseDir?: string
): ParsedBotItemFileLinkRef | null {
  if (!rawRef || !rawRef.trim()) {
    return null
  }
  // Preserve trailing spaces in valid Linux/macOS path names; only trim leading whitespace before scheme checks.
  const extracted = extractFileLinkCandidate(rawRef.trimStart())
  if (!extracted) {
    return null
  }
  let candidate = extracted.candidate
  if (
    extracted.hostId === LOCAL_EXECUTION_HOST_ID &&
    baseDir &&
    !/^(?:[A-Za-z]:[\\/]|[/\\]|~(?:[\\/]|$))/.test(candidate)
  ) {
    const baseFlavor = isPosixAbsolutePath(baseDir) ? 'posix' : 'windows'
    if (isRuntimePathAbsolute(baseDir, baseFlavor)) {
      candidate = resolveRuntimePath(baseDir, candidate, baseFlavor)
    }
  }
  const pathKey = normalizeRegisteredWorktreePath(candidate, extracted.hostId, localPlatform)
  if (!pathKey) {
    return null
  }
  const legacyDecodedPathKey = extracted.legacyUncCandidate
    ? (normalizeRegisteredWorktreePath(
        extracted.legacyUncCandidate,
        extracted.hostId,
        localPlatform
      ) ?? undefined)
    : undefined
  return {
    hostId: extracted.hostId,
    pathKey,
    ...(legacyDecodedPathKey && legacyDecodedPathKey !== pathKey ? { legacyDecodedPathKey } : {})
  }
}

/** Normalizes a registered worktree's optional hostId to a canonical ExecutionHostId (default `'local'`). */
export function resolveWorktreeExecutionHost(hostId: string | null | undefined): ExecutionHostId {
  return normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
}

/** Only registered non-main, non-prunable git worktrees qualify; main checkouts, prunable checkouts, and folder workspaces do not. */
function isEligibleOpenChildWorktree(worktree: BotItemRegisteredWorktree): boolean {
  if (
    !worktree.path.trim() ||
    worktree.isMainWorktree === true ||
    worktree.prunable === true ||
    worktree.workspaceKind === 'folder-workspace' ||
    isFolderWorkspaceInstanceId(worktree.id)
  ) {
    return false
  }
  const scope = parseWorkspaceKey(worktree.id)
  if (scope && scope.type !== 'worktree') {
    return false
  }
  return true
}

/** Finds linked `file:` refs that match still-open registered child git worktrees on the same execution host. */
export function matchOpenLinkedWorktrees(
  links: readonly BotItemLinkView[],
  registeredWorktrees: readonly BotItemRegisteredWorktree[],
  localPlatform: NodeJS.Platform = defaultLocalPlatform(),
  baseDir?: string
): BotItemOpenWorktree[] {
  if (registeredWorktrees.length === 0) {
    return []
  }
  const byHostAndPath = new Map<string, BotItemRegisteredWorktree[]>()
  for (const worktree of registeredWorktrees) {
    if (!isEligibleOpenChildWorktree(worktree)) {
      continue
    }
    const wtHost = resolveWorktreeExecutionHost(worktree.hostId)
    const pathKey = normalizeRegisteredWorktreePath(worktree.path, wtHost, localPlatform)
    if (!pathKey) {
      continue
    }
    const hostKey = `${wtHost}\0${pathKey}`
    const bucket = byHostAndPath.get(hostKey)
    if (bucket) {
      bucket.push(worktree)
    } else {
      byHostAndPath.set(hostKey, [worktree])
    }
  }
  if (byHostAndPath.size === 0) {
    return []
  }
  const open: BotItemOpenWorktree[] = []
  const seen = new Set<string>()
  for (const link of links) {
    if (link.kind !== 'file') {
      continue
    }
    const parsed = parseBotItemFileLinkRef(link.ref, localPlatform, baseDir)
    if (!parsed) {
      continue
    }
    const matches =
      byHostAndPath.get(`${parsed.hostId}\0${parsed.pathKey}`) ??
      (parsed.legacyDecodedPathKey
        ? byHostAndPath.get(`${parsed.hostId}\0${parsed.legacyDecodedPathKey}`)
        : undefined)
    if (!matches) {
      continue
    }
    for (const wt of matches) {
      const dedupeKey = `${resolveWorktreeExecutionHost(wt.hostId)}\0${wt.id}`
      if (seen.has(dedupeKey)) {
        continue
      }
      seen.add(dedupeKey)
      open.push({
        ref: link.ref,
        worktreeId: wt.id,
        path: wt.path,
        branch: wt.branch ?? null,
        displayName: wt.displayName ?? null,
        hostId: wt.hostId ?? null
      })
    }
  }
  return open
}
