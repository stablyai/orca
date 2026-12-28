// Matches linked `file:` refs on a bot item against open child git worktrees in Orca's registry.
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison,
  resolveRuntimePath
} from '../../file-access/cross-platform-path'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import type { BotItemLinkView } from './bot-items'

export type BotItemRegisteredWorktree = {
  id: string
  path: string
  branch?: string | null
  displayName?: string | null
  isMainWorktree?: boolean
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
}

const HOST_QUALIFIED_FILE_REF_RE = /^((?:ssh|runtime):[^:/\\]+):(.+)$/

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
  return `//${authority}${decodedPath}`
}

/** Normalizes a plain registered worktree path without URI percent-decoding (preserves literal `%`). */
export function normalizeRegisteredWorktreePath(rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed || !isRuntimePathAbsolute(trimmed)) {
    return null
  }
  return normalizeRuntimePathForComparison(resolveRuntimePath(trimmed, trimmed))
}

function extractFileLinkCandidate(
  trimmed: string
): { hostId: ExecutionHostId; candidate: string } | null {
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
  return { hostId: LOCAL_EXECUTION_HOST_ID, candidate: body }
}

/**
 * Parses a bot-item `file:` ref into its execution host scope and cross-platform path key.
 * Plain paths and `file://localhost/...` / `file:///...` / WSL URIs bind to `'local'`, never SSH twins;
 * explicit `ssh:<target>:/path` or `runtime:<env>:/path` refs bind to that execution host.
 */
export function parseBotItemFileLinkRef(rawRef: string): ParsedBotItemFileLinkRef | null {
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return null
  }
  const extracted = extractFileLinkCandidate(trimmed)
  if (!extracted) {
    return null
  }
  const pathKey = normalizeRegisteredWorktreePath(extracted.candidate)
  return pathKey ? { hostId: extracted.hostId, pathKey } : null
}

/** Normalizes a registered worktree's optional hostId to a canonical ExecutionHostId (default `'local'`). */
export function resolveWorktreeExecutionHost(hostId: string | null | undefined): ExecutionHostId {
  return normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
}

/** Only registered non-main git worktrees qualify; main checkouts and folder/floating workspaces do not. */
function isEligibleOpenChildWorktree(worktree: BotItemRegisteredWorktree): boolean {
  if (!worktree.path.trim() || worktree.isMainWorktree === true) {
    return false
  }
  if (worktree.workspaceKind === 'folder-workspace') {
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
  registeredWorktrees: readonly BotItemRegisteredWorktree[]
): BotItemOpenWorktree[] {
  if (registeredWorktrees.length === 0) {
    return []
  }
  const byHostAndPath = new Map<string, BotItemRegisteredWorktree[]>()
  for (const worktree of registeredWorktrees) {
    if (!isEligibleOpenChildWorktree(worktree)) {
      continue
    }
    const pathKey = normalizeRegisteredWorktreePath(worktree.path)
    if (!pathKey) {
      continue
    }
    const hostKey = `${resolveWorktreeExecutionHost(worktree.hostId)}\0${pathKey}`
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
    const parsed = parseBotItemFileLinkRef(link.ref)
    if (!parsed) {
      continue
    }
    const matches = byHostAndPath.get(`${parsed.hostId}\0${parsed.pathKey}`)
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
