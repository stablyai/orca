export type JjSnapshotCommit = {
  changeId: string
  commitId: string
  /** First line only; empty when the change has no description yet. */
  description: string
  isEmpty: boolean
  hasConflict: boolean
  bookmarks: string[]
  parentCommitIds: string[]
}

export type JjSnapshotChangeStatus = 'modified' | 'added' | 'removed' | 'renamed' | 'copied'

/** What sits at a path on one side of a change. Only `file` has contents Orca can show. */
export type JjSnapshotEntryType = 'file' | 'symlink' | 'conflict' | 'other' | 'absent'

export type JjSnapshotChange = {
  /** Workspace-relative and `/`-separated on every platform, exactly as jj names it. */
  path: string
  status: JjSnapshotChangeStatus
  /** Set for renames and copies. */
  sourcePath?: string
  sourceType: JjSnapshotEntryType
  targetType: JjSnapshotEntryType
}

/**
 * A jj workspace as of one operation. It describes jj's last snapshot of the working copy, not the
 * files on disk: edits made since that snapshot are not in it.
 */
export type JjWorkspaceSnapshot = {
  operationId: string
  workingCopy: JjSnapshotCommit
  /** In the working copy's own parent order. */
  parents: JjSnapshotCommit[]
  /** Changes in the working-copy commit relative to its parents, capped at JJ_SNAPSHOT_MAX_CHANGES. */
  changes: JjSnapshotChange[]
  changesTruncated: boolean
  conflictedPaths: string[]
  conflictedPathsTruncated: boolean
}

export type JjSnapshotCommitRow = JjSnapshotCommit & {
  isWorkingCopy: boolean
  conflictedPaths: string[]
}

export const JJ_SNAPSHOT_MAX_CHANGES = 2000
// Paths dominate the payload; this keeps a snapshot far below the remote RPC frame budget.
export const JJ_SNAPSHOT_MAX_PATH_CHARS = 256 * 1024

export const JJ_SNAPSHOT_COMMITS_REVSET = '@ | @-'

export const JJ_SNAPSHOT_COMMIT_TEMPLATE =
  'json({"current" => current_working_copy, "changeId" => change_id, "commitId" => commit_id, ' +
  '"description" => description.first_line(), "empty" => empty, "conflict" => conflict, ' +
  '"bookmarks" => local_bookmarks.map(|b| b.name()), "parents" => parents.map(|p| p.commit_id()), ' +
  '"conflictedPaths" => conflicted_files.map(|f| f.path())}) ++ "\\n"'

export const JJ_SNAPSHOT_CHANGE_TEMPLATE =
  'json({"path" => path, "status" => status, "sourcePath" => source.path(), ' +
  '"sourceType" => source.file_type(), "targetType" => target.file_type()}) ++ "\\n"'

const CHANGE_STATUSES: ReadonlySet<string> = new Set([
  'modified',
  'added',
  'removed',
  'renamed',
  'copied'
])

function isChangeStatus(value: unknown): value is JjSnapshotChangeStatus {
  return typeof value === 'string' && CHANGE_STATUSES.has(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function entryType(value: unknown): JjSnapshotEntryType | null {
  if (typeof value !== 'string') {
    return null
  }
  if (value === '') {
    return 'absent'
  }
  return value === 'file' || value === 'symlink' || value === 'conflict' ? value : 'other'
}

/**
 * True for a path jj could have listed: relative, with no empty, `.` or `..` segment. A backslash is
 * an ordinary character in a jj path, never a separator.
 */
export function isJjWorkspaceRelativePath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 4096 &&
    !path.includes('\0') &&
    !path.startsWith('/') &&
    path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  )
}

type JsonRow = ReadonlyMap<string, unknown>

function parseJsonLines(stdout: string): JsonRow[] | null {
  const rows: JsonRow[] = []
  for (const line of stdout.split('\n')) {
    if (line === '') {
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return null
    }
    if (typeof value !== 'object' || value === null) {
      return null
    }
    rows.push(new Map<string, unknown>(Object.entries(value)))
  }
  return rows
}

/** Returns null when any row is not the expected shape, so callers never act on a partial listing. */
export function parseJjSnapshotCommits(stdout: string): JjSnapshotCommitRow[] | null {
  const rows = parseJsonLines(stdout)
  if (!rows) {
    return null
  }
  const commits: JjSnapshotCommitRow[] = []
  for (const row of rows) {
    const current = row.get('current')
    const changeId = row.get('changeId')
    const commitId = row.get('commitId')
    const description = row.get('description')
    const empty = row.get('empty')
    const conflict = row.get('conflict')
    const bookmarks = row.get('bookmarks')
    const parents = row.get('parents')
    const conflictedPaths = row.get('conflictedPaths')
    if (
      typeof current !== 'boolean' ||
      typeof changeId !== 'string' ||
      typeof commitId !== 'string' ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commitId) ||
      typeof description !== 'string' ||
      typeof empty !== 'boolean' ||
      typeof conflict !== 'boolean' ||
      !isStringArray(bookmarks) ||
      !isStringArray(parents) ||
      !isStringArray(conflictedPaths) ||
      !conflictedPaths.every(isJjWorkspaceRelativePath)
    ) {
      return null
    }
    commits.push({
      isWorkingCopy: current,
      changeId,
      commitId,
      description,
      isEmpty: empty,
      hasConflict: conflict,
      bookmarks,
      parentCommitIds: parents,
      conflictedPaths
    })
  }
  return commits
}

export function parseJjSnapshotChanges(stdout: string): JjSnapshotChange[] | null {
  const rows = parseJsonLines(stdout)
  if (!rows) {
    return null
  }
  const changes: JjSnapshotChange[] = []
  for (const row of rows) {
    const path = row.get('path')
    const status = row.get('status')
    const sourcePath = row.get('sourcePath')
    const sourceType = entryType(row.get('sourceType'))
    const targetType = entryType(row.get('targetType'))
    if (
      typeof path !== 'string' ||
      !isJjWorkspaceRelativePath(path) ||
      !isChangeStatus(status) ||
      typeof sourcePath !== 'string' ||
      !sourceType ||
      !targetType
    ) {
      return null
    }
    const change: JjSnapshotChange = { path, status, sourceType, targetType }
    if (status === 'renamed' || status === 'copied') {
      if (!isJjWorkspaceRelativePath(sourcePath)) {
        return null
      }
      change.sourcePath = sourcePath
    }
    changes.push(change)
  }
  return changes
}

/** Keeps whole rows from the front until either the row or the character budget is spent. */
export function capJjSnapshotRows<T>(
  rows: readonly T[],
  pathChars: (row: T) => number
): { rows: T[]; truncated: boolean } {
  const kept: T[] = []
  let chars = 0
  for (const row of rows) {
    chars += pathChars(row)
    if (kept.length >= JJ_SNAPSHOT_MAX_CHANGES || chars > JJ_SNAPSHOT_MAX_PATH_CHARS) {
      return { rows: kept, truncated: true }
    }
    kept.push(row)
  }
  return { rows: kept, truncated: false }
}
