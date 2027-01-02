import type { GitFileStatus, GitStatusEntry } from './git-status-types'

type StatusPath = Pick<GitStatusEntry, 'path' | 'status' | 'submodule'>
import { normalizeRelativePath } from '../../file-access/cross-platform-path'

const STATUS_PRIORITY: Record<GitFileStatus, number> = {
  deleted: 5,
  modified: 4,
  added: 3,
  untracked: 3,
  renamed: 2,
  copied: 1
}

function getDominantStatus(statuses: Iterable<GitFileStatus>): GitFileStatus | null {
  let dominantStatus: GitFileStatus | null = null
  let dominantPriority = -1

  for (const status of statuses) {
    const priority = STATUS_PRIORITY[status]
    if (priority > dominantPriority) {
      dominantStatus = status
      dominantPriority = priority
    }
  }

  return dominantStatus
}

// Git separates paths with '/' on every OS; a backslash is part of a POSIX file name.
export function buildStatusMap(
  entries: readonly StatusPath[],
  ignoreCase = false
): Map<string, GitFileStatus> {
  const statusByPath = new Map<string, GitFileStatus>()

  for (const entry of entries) {
    const existing = statusByPath.get(entry.path)
    const resolved = existing
      ? (getDominantStatus([existing, entry.status]) ?? entry.status)
      : entry.status
    statusByPath.set(entry.path, resolved)
  }

  return ignoringPathCase(statusByPath, ignoreCase)
}

export function buildFolderStatusMap(
  entries: readonly StatusPath[],
  ignoreCase = false
): Map<string, GitFileStatus | null> {
  const folderStatuses = new Map<string, GitFileStatus[]>()
  const spellingsByFolded = ignoreCase ? new Map<string, Set<string>>() : null

  for (const entry of entries) {
    if (!shouldPropagateStatus(entry.status)) {
      continue
    }

    const segments = entry.path.split('/').filter(Boolean)
    // A changed submodule is reported as its own folder's path.
    if (!entry.submodule) {
      segments.pop()
    }

    let currentPath = ''
    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment
      const key = spellingsByFolded ? foldPathCase(currentPath) : currentPath
      if (spellingsByFolded) {
        let spellings = spellingsByFolded.get(key)
        if (!spellings) {
          spellings = new Set()
          spellingsByFolded.set(key, spellings)
        }
        spellings.add(currentPath)
      }
      const statuses = folderStatuses.get(key)
      if (statuses) {
        statuses.push(entry.status)
      } else {
        folderStatuses.set(key, [entry.status])
      }
    }
  }

  const result = new Map<string, GitFileStatus | null>()
  for (const [key, statuses] of folderStatuses) {
    const dominant = getDominantStatus(statuses)
    if (spellingsByFolded) {
      for (const spelling of spellingsByFolded.get(key) ?? []) {
        result.set(spelling, dominant)
      }
    } else {
      result.set(key, dominant)
    }
  }
  return ignoringPathCase(result, ignoreCase)
}

/** Lets getPathDecoration fall back to another casing where Git itself ignores case. */
export function ignoringPathCase<T>(byPath: Map<string, T>, ignoreCase: boolean): Map<string, T> {
  if (ignoreCase) {
    ignoreCaseMaps.add(byPath)
  }
  return byPath
}

function shouldPropagateStatus(status: GitFileStatus): boolean {
  return status !== 'deleted'
}

// Code units below U+0300 never change under NFC, so ASCII and Latin-1 paths skip normalize().
const MAY_CHANGE_UNDER_NFC = /[\u0300-\uffff]/
const NON_ASCII = /[\u0080-\uffff]/
const AMBIGUOUS_CASE_FOLD = Symbol('ambiguous-case-fold')
const ignoreCaseMaps = new WeakSet<ReadonlyMap<string, unknown>>()
const foldedKeysByMap = new WeakMap<
  ReadonlyMap<string, unknown>,
  Map<string, string | typeof AMBIGUOUS_CASE_FOLD>
>()

function composedVariant(relativePath: string): string | null {
  if (!MAY_CHANGE_UNDER_NFC.test(relativePath)) {
    return null
  }
  const composed = relativePath.normalize('NFC')
  return composed === relativePath ? null : composed
}

function foldPathCase(relativePath: string): string {
  const normalized = MAY_CHANGE_UNDER_NFC.test(relativePath)
    ? relativePath.normalize('NFC')
    : relativePath
  return normalized.toLowerCase()
}

function getFoldedKeyMap<T>(
  byPath: ReadonlyMap<string, T>
): Map<string, string | typeof AMBIGUOUS_CASE_FOLD> {
  let folded = foldedKeysByMap.get(byPath)
  if (folded) {
    return folded
  }
  folded = new Map<string, string | typeof AMBIGUOUS_CASE_FOLD>()
  for (const [key, value] of byPath) {
    const foldedKey = foldPathCase(key)
    const existingKey = folded.get(foldedKey)
    if (existingKey === undefined) {
      folded.set(foldedKey, key)
    } else if (existingKey !== AMBIGUOUS_CASE_FOLD && byPath.get(existingKey) !== value) {
      folded.set(foldedKey, AMBIGUOUS_CASE_FOLD)
    }
  }
  foldedKeysByMap.set(byPath, folded)
  return folded
}

// Why: macOS lists names as stored, often decomposed (NFD), while Git reports them composed (NFC).
// On repositories with core.ignorecase=true, disk casing can also differ from Git's tracked spelling.
// Exact and composed spellings always win first; case-folding only runs when Git reports ignoreCase.
export function getPathDecoration<T>(
  byPath: ReadonlyMap<string, T>,
  relativePath: string
): T | null {
  if (byPath.size === 0) {
    return null
  }
  const direct = byPath.get(relativePath)
  if (direct !== undefined) {
    return direct
  }
  const composed = composedVariant(relativePath)
  if (composed !== null) {
    const composedHit = byPath.get(composed)
    if (composedHit !== undefined) {
      return composedHit
    }
  }
  if (!ignoreCaseMaps.has(byPath)) {
    return null
  }
  const matchedKey = getFoldedKeyMap(byPath).get(foldPathCase(relativePath))
  if (matchedKey === undefined || matchedKey === AMBIGUOUS_CASE_FOLD) {
    return null
  }
  return byPath.get(matchedKey) ?? null
}

const UNICODE_TWIN_FORMS: readonly ('NFC' | 'NFD')[] = ['NFC', 'NFD']

/** The spelling `isListed` accepts for `relativePath`: as given, else its NFC/NFD twin. */
export function listedPathSpelling(
  relativePath: string,
  isListed: (path: string) => boolean,
  foldsUnicodeSpellings: () => boolean
): string {
  if (!NON_ASCII.test(relativePath) || isListed(relativePath)) {
    return relativePath
  }
  for (const form of UNICODE_TWIN_FORMS) {
    const twin = relativePath.normalize(form)
    if (twin !== relativePath && isListed(twin)) {
      // Only macOS hosts read both spellings as one file, so ask only once a twin exists.
      return foldsUnicodeSpellings() ? twin : relativePath
    }
  }
  return relativePath
}

/** Matches `target` as spelled, or its NFC/NFD twin where the host reads both as one file. */
export function pathSpellingMatcher(
  target: string,
  foldsUnicodeSpellings: () => boolean
): (path: string) => boolean {
  if (!NON_ASCII.test(target)) {
    return (path) => path === target
  }
  const twins = new Set(UNICODE_TWIN_FORMS.map((form) => target.normalize(form)))
  twins.delete(target)
  return (path) => path === target || (twins.has(path) && foldsUnicodeSpellings())
}

/** Counts `paths` so either NFC/NFD spelling looks up one total where the host reads both as one file. */
export function countPathSpellings(
  paths: Iterable<string>,
  foldsUnicodeSpellings: () => boolean
): (path: string) => number {
  const counts = new Map<string, number>()
  const isCounted = (path: string): boolean => counts.has(path)
  let hasUnicodePath = false
  for (const path of paths) {
    let key = path
    if (NON_ASCII.test(path)) {
      hasUnicodePath = true
      key = listedPathSpelling(path, isCounted, foldsUnicodeSpellings)
    }
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  if (!hasUnicodePath) {
    return (path) => counts.get(path) ?? 0
  }
  return (path) =>
    counts.get(path) ?? counts.get(listedPathSpelling(path, isCounted, foldsUnicodeSpellings)) ?? 0
}

function hasPathOrComposed(paths: ReadonlySet<string>, relativePath: string): boolean {
  if (paths.has(relativePath)) {
    return true
  }
  const composed = composedVariant(relativePath)
  return composed !== null && paths.has(composed)
}

export function isPathIgnored(ignored: Set<string>, relativePath: string): boolean {
  if (ignored.size === 0) {
    return false
  }
  if (hasPathOrComposed(ignored, relativePath)) {
    return true
  }
  let candidate = relativePath
  for (;;) {
    const idx = candidate.lastIndexOf('/')
    if (idx <= 0) {
      return false
    }
    candidate = candidate.slice(0, idx)
    if (hasPathOrComposed(ignored, candidate)) {
      return true
    }
  }
}

export function shouldShowIgnoredDecoration(
  nodeStatus: GitFileStatus | null,
  ignored: Set<string>,
  relativePath: string
): boolean {
  return !nodeStatus && isPathIgnored(ignored, relativePath)
}

export function buildIgnoredSet(
  ignoredPaths: readonly string[] | undefined,
  rootPath?: string | null
): Set<string> {
  const set = new Set<string>()
  if (!ignoredPaths) {
    return set
  }
  for (const rawPath of ignoredPaths) {
    const path = normalizeRelativePath(rawPath, rootPath)
    set.add(path.endsWith('/') ? path.slice(0, -1) : path)
  }
  return set
}
