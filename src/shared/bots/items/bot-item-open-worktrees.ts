// Matches linked `file:` refs on a bot item against open child git worktrees in Orca's registry.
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

/**
 * Normalizes a bot-item `file:` ref (plain path, `file:<path>`, or `file://...` URL, including
 * `///...` / `//localhost/...` bodies stripped by `parseItemLink`) into a cross-platform path
 * comparison key. Returns null for empty or non-absolute paths.
 */
export function normalizeBotItemFileRefPath(rawRef: string): string | null {
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return null
  }
  const hasFileUrlPrefix = /^file:\/\//i.test(trimmed)
  const body = /^file:/i.test(trimmed) ? trimmed.slice('file:'.length) : trimmed
  if (!body) {
    return null
  }
  let candidate: string
  if (body.startsWith('///')) {
    const decoded = safeDecodeUriPath(body.slice(2))
    candidate = /^\/[A-Za-z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded
  } else if (/^\/\/localhost(?:\/|$)/i.test(body)) {
    const rest = body.slice('//localhost'.length) || '/'
    const decoded = safeDecodeUriPath(rest)
    candidate = /^\/[A-Za-z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded
  } else if (hasFileUrlPrefix) {
    candidate = safeDecodeUriPath(body)
  } else {
    candidate = body
  }
  if (!isRuntimePathAbsolute(candidate)) {
    return null
  }
  return normalizeRuntimePathForComparison(resolveRuntimePath(candidate, candidate))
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

/** Finds linked `file:` refs that match still-open registered child git worktrees. */
export function matchOpenLinkedWorktrees(
  links: readonly BotItemLinkView[],
  registeredWorktrees: readonly BotItemRegisteredWorktree[]
): BotItemOpenWorktree[] {
  if (registeredWorktrees.length === 0) {
    return []
  }
  const byPath = new Map<string, BotItemRegisteredWorktree[]>()
  for (const worktree of registeredWorktrees) {
    if (!isEligibleOpenChildWorktree(worktree)) {
      continue
    }
    const key = normalizeBotItemFileRefPath(worktree.path)
    if (!key) {
      continue
    }
    const bucket = byPath.get(key)
    if (bucket) {
      bucket.push(worktree)
    } else {
      byPath.set(key, [worktree])
    }
  }
  if (byPath.size === 0) {
    return []
  }
  const open: BotItemOpenWorktree[] = []
  const seen = new Set<string>()
  for (const link of links) {
    if (link.kind !== 'file') {
      continue
    }
    const key = normalizeBotItemFileRefPath(link.ref)
    if (!key) {
      continue
    }
    const matches = byPath.get(key)
    if (!matches) {
      continue
    }
    for (const wt of matches) {
      const dedupeKey = `${wt.hostId ?? 'local'}::${wt.id}`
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
