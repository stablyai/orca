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
  const trimmed = rawUrl.trim()
  if (!/^file:\/\//i.test(trimmed)) {
    return null
  }
  const rest = trimmed.slice('file://'.length)
  if (!rest) {
    return null
  }
  if (rest.startsWith('/')) {
    return stripLeadingWindowsDriveSlash(safeDecodeUriPath(rest))
  }
  if (/^localhost(?:\/|$)/i.test(rest)) {
    const pathPart = rest.slice('localhost'.length) || '/'
    return stripLeadingWindowsDriveSlash(safeDecodeUriPath(pathPart))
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
  const trimmed = canonicalRef.trim()
  if (!trimmed) {
    return []
  }
  const refs = new Set<string>()
  const add = (candidate: string | undefined): void => {
    const value = candidate?.trim()
    if (value && value !== trimmed) {
      refs.add(value)
    }
  }
  add(rawLegacyRef)
  if (trimmed.startsWith('\\\\')) {
    const slash = trimmed.indexOf('\\', 2)
    if (slash > 2) {
      const authority = trimmed.slice(2, slash)
      const forwardTail = trimmed.slice(slash).replaceAll('\\', '/')
      add(`//${authority}${forwardTail}`)
      add(`//${authority}${encodeUriPathSegments(forwardTail)}`)
    }
  } else if (trimmed.startsWith('//') && !trimmed.startsWith('///')) {
    const slash = trimmed.indexOf('/', 2)
    if (slash > 2) {
      const authority = trimmed.slice(2, slash)
      const tail = trimmed.slice(slash)
      add(`\\\\${authority}${tail.replaceAll('/', '\\')}`)
      add(`//${authority}${encodeUriPathSegments(tail)}`)
    }
  } else if (trimmed.startsWith('/')) {
    const encoded = encodeUriPathSegments(trimmed)
    add(`//${trimmed}`)
    add(`//${encoded}`)
    add(`//localhost${trimmed}`)
    add(`//localhost${encoded}`)
  } else if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    const forward = trimmed.replaceAll('\\', '/')
    const encoded = `${forward.slice(0, 2)}${encodeUriPathSegments(forward.slice(2))}`
    add(`///${forward}`)
    add(`///${encoded}`)
    add(`//localhost/${forward}`)
    add(`//localhost/${encoded}`)
  }
  return [...refs]
}

/** Normalizes a plain registered worktree path without URI percent-decoding (preserves literal `%` and POSIX backslashes). */
export function normalizeRegisteredWorktreePath(
  rawPath: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  localPlatform: NodeJS.Platform = defaultLocalPlatform()
): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed) {
    return null
  }
  const isPosix = isPosixAbsolutePath(trimmed)
  const isWindowsRoot =
    !isPosix &&
    (/^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\') || trimmed.startsWith('//'))
  if (!isPosix && !isWindowsRoot) {
    return null
  }
  const pathFlavor = isPosix ? 'posix' : 'windows'
  if (!isRuntimePathAbsolute(trimmed, pathFlavor)) {
    return null
  }
  const resolved = resolveRuntimePath(trimmed, trimmed, pathFlavor)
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
 */
export function parseBotItemFileLinkRef(
  rawRef: string,
  localPlatform: NodeJS.Platform = defaultLocalPlatform()
): ParsedBotItemFileLinkRef | null {
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return null
  }
  const extracted = extractFileLinkCandidate(trimmed)
  if (!extracted) {
    return null
  }
  const pathKey = normalizeRegisteredWorktreePath(
    extracted.candidate,
    extracted.hostId,
    localPlatform
  )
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
  localPlatform: NodeJS.Platform = defaultLocalPlatform()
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
    const parsed = parseBotItemFileLinkRef(link.ref, localPlatform)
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
