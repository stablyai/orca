import type { AgentSessionEditedFile } from '../agent-session/lifecycle/records/agent-session-edited-files'
import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike,
  normalizeRelativePath,
  normalizeRuntimePathSeparators,
  relativePathInsideRoot
} from '../file-access/cross-platform-path'
import { parseWslUncPath, windowsDrivePathToLinux } from '../file-access/wsl-paths'
import type { GitFileStatus, GitStatusEntry } from '../git/status/git-status-types'

type GitStatusArea = GitStatusEntry['area']

export type SessionUncommittedFile = {
  /** Worktree-relative POSIX path as reported by `git status`. */
  path: string
  status: GitFileStatus
  /** Merged areas when a file has both staged and unstaged edits. */
  areas: readonly GitStatusArea[]
  added?: number
  removed?: number
}

export type SessionUncommittedChanges = {
  files: readonly SessionUncommittedFile[]
  count: number
}

export type WorktreeSessionsUncommittedSummary = {
  /** Number of distinct uncommitted files touched by sessions in this worktree. */
  fileCount: number
  /** Number of sessions that currently have at least one unhandled uncommitted file. */
  sessionCount: number
  files: readonly SessionUncommittedFile[]
}

function isPosixAbsolute(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//')
}

function stripLeadingDotSlash(value: string): string {
  let current = value
  while (current.startsWith('./')) {
    current = current.slice(2)
  }
  return current
}

/**
 * Convert an agent-recorded edited path (relative, POSIX absolute, Windows absolute, or WSL Linux
 * path inside a WSL UNC worktree) into a worktree-relative POSIX path matching `git status`.
 * Returns `null` when an absolute path lies outside `worktreePath`.
 */
export function resolveWorktreeRelativePath(
  filePath: string,
  worktreePath: string | null | undefined
): string | null {
  const trimmed = filePath.trim()
  if (!trimmed) {
    return null
  }
  const isAbsolute = isPosixAbsolute(trimmed) || isWindowsAbsolutePathLike(trimmed)
  if (!isAbsolute) {
    const normalized = stripLeadingDotSlash(normalizeRelativePath(trimmed, worktreePath))
    return normalized && normalized !== '.' ? normalized : null
  }
  if (!worktreePath) {
    return null
  }
  const direct = relativePathInsideRoot(worktreePath, trimmed)
  if (direct !== null) {
    const normalized = stripLeadingDotSlash(normalizeRuntimePathSeparators(direct))
    return normalized || null
  }
  // Agents running inside WSL emit Linux paths (`/home/...` or `/mnt/c/...`) while the host
  // worktree path can be a WSL UNC share (`\\wsl.localhost\Ubuntu\home\...`) or Windows drive path.
  if (isPosixAbsolute(trimmed)) {
    const wslWorktree = parseWslUncPath(worktreePath)
    if (wslWorktree) {
      const fromWsl = relativePathInsideRoot(wslWorktree.linuxPath, trimmed)
      if (fromWsl !== null) {
        return stripLeadingDotSlash(fromWsl) || null
      }
    }
    const linuxWorktree = windowsDrivePathToLinux(worktreePath)
    if (linuxWorktree) {
      const fromDrvfs = relativePathInsideRoot(linuxWorktree, trimmed)
      if (fromDrvfs !== null) {
        return stripLeadingDotSlash(fromDrvfs) || null
      }
    }
  }
  return null
}

/** Comparison key for a worktree-relative path: NFC-normalized, case-folded only on Windows roots. */
export function worktreeRelativePathKey(
  relativePath: string,
  worktreePath: string | null | undefined
): string {
  const normalized = stripLeadingDotSlash(
    normalizeRelativePath(relativePath, worktreePath)
  ).normalize('NFC')
  return worktreePath && isCaseInsensitiveRuntimeRoot(worktreePath)
    ? normalized.toLowerCase()
    : normalized
}

type MergedGitStatusFile = {
  path: string
  status: GitFileStatus
  areas: GitStatusArea[]
  added?: number
  removed?: number
}

const STATUS_PRIORITY: Record<GitFileStatus, number> = {
  deleted: 0,
  renamed: 1,
  added: 2,
  modified: 3,
  copied: 4,
  untracked: 5
}

function mergeGitStatusEntriesByKey(
  entries: readonly GitStatusEntry[],
  worktreePath: string | null | undefined
): {
  byKey: Map<string, MergedGitStatusFile>
  byOldKey: Map<string, MergedGitStatusFile>
} {
  const byKey = new Map<string, MergedGitStatusFile>()
  const byOldKey = new Map<string, MergedGitStatusFile>()
  for (const entry of entries) {
    const key = worktreeRelativePathKey(entry.path, worktreePath)
    let merged = byKey.get(key)
    if (!merged) {
      merged = {
        path: entry.path,
        status: entry.status,
        areas: [entry.area],
        ...(entry.added !== undefined ? { added: entry.added } : {}),
        ...(entry.removed !== undefined ? { removed: entry.removed } : {})
      }
      byKey.set(key, merged)
    } else {
      if (!merged.areas.includes(entry.area)) {
        merged.areas.push(entry.area)
      }
      if (STATUS_PRIORITY[entry.status] < STATUS_PRIORITY[merged.status]) {
        merged.status = entry.status
      }
      if (entry.added !== undefined) {
        merged.added = (merged.added ?? 0) + entry.added
      }
      if (entry.removed !== undefined) {
        merged.removed = (merged.removed ?? 0) + entry.removed
      }
    }
    if (entry.oldPath) {
      byOldKey.set(worktreeRelativePathKey(entry.oldPath, worktreePath), merged)
    }
  }
  return { byKey, byOldKey }
}

/**
 * Intersect a session's edited files with the worktree's live `git status` entries.
 * Files already observed clean after their latest edit timestamp (`observedCleanEditAtByPath`)
 * are excluded so previously committed sessions do not re-light when another session edits the
 * same file later.
 */
export function matchSessionUncommittedChanges(input: {
  editedFiles: readonly AgentSessionEditedFile[] | undefined
  worktreePath: string | null | undefined
  gitStatusEntries: readonly GitStatusEntry[] | undefined
  observedCleanEditAtByPath?: Readonly<Record<string, number>>
}): SessionUncommittedChanges | null {
  const { editedFiles, worktreePath, gitStatusEntries, observedCleanEditAtByPath } = input
  if (!editedFiles?.length || !gitStatusEntries?.length) {
    return null
  }
  const { byKey, byOldKey } = mergeGitStatusEntriesByKey(gitStatusEntries, worktreePath)
  const matchedByCanonicalPath = new Map<string, SessionUncommittedFile>()
  for (const edited of editedFiles) {
    const relative = resolveWorktreeRelativePath(edited.path, worktreePath)
    if (!relative) {
      continue
    }
    const key = worktreeRelativePathKey(relative, worktreePath)
    const cleanedAt = observedCleanEditAtByPath?.[key]
    if (cleanedAt !== undefined && edited.editedAt <= cleanedAt) {
      continue
    }
    const dirty = byKey.get(key) ?? byOldKey.get(key)
    if (!dirty) {
      continue
    }
    const dirtyKey = worktreeRelativePathKey(dirty.path, worktreePath)
    if (!matchedByCanonicalPath.has(dirtyKey)) {
      matchedByCanonicalPath.set(dirtyKey, dirty)
    }
  }
  if (matchedByCanonicalPath.size === 0) {
    return null
  }
  const files = [...matchedByCanonicalPath.values()]
  return { files, count: files.length }
}

/** Roll up uncommitted changes across all sessions belonging to one worktree (e.g. collapsed stack). */
export function aggregateWorktreeSessionsUncommittedChanges(
  perSession: readonly (SessionUncommittedChanges | null | undefined)[],
  worktreePath: string | null | undefined
): WorktreeSessionsUncommittedSummary | null {
  let sessionCount = 0
  const uniqueFiles = new Map<string, SessionUncommittedFile>()
  for (const session of perSession) {
    if (!session || session.count === 0) {
      continue
    }
    sessionCount += 1
    for (const file of session.files) {
      const key = worktreeRelativePathKey(file.path, worktreePath)
      if (!uniqueFiles.has(key)) {
        uniqueFiles.set(key, file)
      }
    }
  }
  if (sessionCount === 0 || uniqueFiles.size === 0) {
    return null
  }
  const files = [...uniqueFiles.values()]
  return {
    fileCount: files.length,
    sessionCount,
    files
  }
}
