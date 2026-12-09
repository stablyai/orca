export const MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES = 500
export const DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000

export type DeletedWorkspaceFolderTombstone = {
  path: string
  priorPaths?: string[]
  worktreeId: string
  removedAt: number
}

function normalizePriorPaths(path: string, value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>([path])
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out.length > 0 ? out : undefined
}

export function normalizeDeletedWorkspaceFolderTombstones(
  value: unknown
): DeletedWorkspaceFolderTombstone[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const out: DeletedWorkspaceFolderTombstone[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const candidate = raw as Record<string, unknown>
    if (
      typeof candidate.path !== 'string' ||
      candidate.path.length === 0 ||
      typeof candidate.worktreeId !== 'string' ||
      candidate.worktreeId.length === 0 ||
      typeof candidate.removedAt !== 'number' ||
      !Number.isFinite(candidate.removedAt)
    ) {
      continue
    }
    const priorPaths = normalizePriorPaths(candidate.path, candidate.priorPaths)
    out.push({
      path: candidate.path,
      ...(priorPaths ? { priorPaths } : {}),
      worktreeId: candidate.worktreeId,
      removedAt: candidate.removedAt
    })
  }
  return out.slice(-MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES)
}

export function appendDeletedWorkspaceFolderTombstone(
  existing: readonly DeletedWorkspaceFolderTombstone[] | undefined,
  entry: DeletedWorkspaceFolderTombstone,
  now = entry.removedAt
): DeletedWorkspaceFolderTombstone[] {
  const cutoff = now - DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS
  const kept = (existing ?? []).filter(
    (item) =>
      Number.isFinite(item.removedAt) &&
      item.removedAt >= cutoff &&
      item.worktreeId !== entry.worktreeId
  )
  const priorPaths = normalizePriorPaths(entry.path, entry.priorPaths)
  kept.push({
    path: entry.path,
    ...(priorPaths ? { priorPaths } : {}),
    worktreeId: entry.worktreeId,
    removedAt: entry.removedAt
  })
  kept.sort((left, right) => left.removedAt - right.removedAt)
  return kept.slice(-MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES)
}
