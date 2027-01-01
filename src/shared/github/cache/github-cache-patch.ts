import type { IssueInfo, PRInfo } from '../pull-requests/pull-request-types'
import { fingerprintString } from '../../text/string-fingerprint'
import { evictStaleEntries } from './bounded-cache-entries'

export type GitHubCache = {
  pr: Record<string, { data: PRInfo | null; fetchedAt: number }>
  issue: Record<string, { data: IssueInfo | null; fetchedAt: number }>
}
type Changes<T> = Record<string, { after: T | null; before?: string; observedAt?: number }>
type GitHubCachePatch = {
  [K in keyof GitHubCache]: Changes<GitHubCache[K][string]>
}
export type GitHubCacheConflicts = {
  [K in keyof GitHubCache]: Record<string, GitHubCache[K][string] | null>
}
export type GitHubCacheReceipt = { writeId: string; conflicts?: GitHubCacheConflicts }
export type GitHubCacheWrite =
  | { cache: GitHubCache }
  | { patch: GitHubCachePatch; writeId?: string }

// Edits and invalidations can keep or reset fetchedAt. Only change the exact version observed.
function version(entry: { fetchedAt: number }): string {
  return fingerprintString(JSON.stringify(entry))
}

function diffEntries<T extends { fetchedAt: number }>(
  previous: Record<string, T>,
  next: Record<string, T>
): Changes<T> {
  const changes: Changes<T> = Object.create(null)
  if (previous === next) {
    return changes
  }
  for (const key of Object.keys(previous)) {
    if (!Object.hasOwn(next, key)) {
      changes[key] = { before: version(previous[key]), after: null }
    }
  }
  for (const [key, after] of Object.entries(next)) {
    const before = Object.hasOwn(previous, key) ? previous[key] : undefined
    if (before === after) {
      continue
    }
    if (!before || after.fetchedAt > before.fetchedAt) {
      changes[key] = { after, observedAt: before?.fetchedAt }
    } else if (after.fetchedAt === 0 || after.fetchedAt === before.fetchedAt) {
      changes[key] = { before: version(before), after }
    }
  }
  return changes
}

export function diffGitHubCache(previous: GitHubCache, next: GitHubCache): GitHubCachePatch | null {
  const pr = diffEntries(previous.pr, next.pr)
  const issue = diffEntries(previous.issue, next.issue)
  return Object.keys(pr).length || Object.keys(issue).length ? { pr, issue } : null
}

function applyEntries<T extends { fetchedAt: number }>(
  current: Record<string, T>,
  changes: Changes<T>
): Record<string, T> {
  let next = current
  for (const [key, { before, after, observedAt }] of Object.entries(changes)) {
    if (key === '__proto__') {
      continue
    }
    const existing = Object.hasOwn(current, key) ? current[key] : undefined
    if (before !== undefined) {
      if (!existing || version(existing) !== before) {
        continue
      }
    } else if (
      !after ||
      after.fetchedAt <= (existing?.fetchedAt ?? 0) ||
      // A refresh can supersede a positive timestamp, but must observe a removal or invalidation.
      (!existing?.fetchedAt && observedAt !== existing?.fetchedAt)
    ) {
      continue
    }
    if (next === current) {
      next = { ...current }
    }
    if (after) {
      next[key] = after
    } else {
      delete next[key]
    }
  }
  return next === current ? current : evictStaleEntries(next)
}

export function applyGitHubCachePatch(current: GitHubCache, patch: GitHubCachePatch): GitHubCache {
  const pr = applyEntries(current.pr, patch.pr)
  const issue = applyEntries(current.issue, patch.issue)
  return pr === current.pr && issue === current.issue ? current : { pr, issue }
}

function conflictingEntries<T>(
  current: Record<string, T>,
  changes: Changes<T>
): Record<string, T | null> {
  const conflicts: Record<string, T | null> = Object.create(null)
  for (const [key, { after }] of Object.entries(changes)) {
    // A local eviction should stay evicted even if a peer has since refreshed that key.
    if (after && key !== '__proto__' && current[key] !== after) {
      conflicts[key] = Object.hasOwn(current, key) ? current[key] : null
    }
  }
  return conflicts
}

export function gitHubCacheConflicts(
  current: GitHubCache,
  patch: GitHubCachePatch
): GitHubCacheConflicts | undefined {
  const pr = conflictingEntries(current.pr, patch.pr)
  const issue = conflictingEntries(current.issue, patch.issue)
  return Object.keys(pr).length || Object.keys(issue).length ? { pr, issue } : undefined
}
