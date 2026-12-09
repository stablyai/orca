export const MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES = 500
export const MAX_DELETED_WORKSPACE_PRIOR_PATHS = 32
export const MAX_DELETED_WORKSPACE_CAPTURED_SESSIONS = 200
const MAX_CAPTURED_FIELD_LENGTH = 256
export const DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000

export type CapturedDeletedWorkspaceSession = {
  agent: string
  providerSessionId: string
}

export type DeletedWorkspaceFolderTombstone = {
  path: string
  priorPaths?: string[]
  capturedSessions?: CapturedDeletedWorkspaceSession[]
  worktreeId: string
  removedAt: number
}

const isAbsoluteCrossPlatformPath = (value: string): boolean =>
  value.startsWith('/') || value.startsWith('\\\\') || /^[a-zA-Z]:[\\/]/.test(value)

function normalizePriorPaths(path: string, value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>([path])
  const out: string[] = []
  for (const item of value) {
    if (
      typeof item === 'string' &&
      item.length > 0 &&
      isAbsoluteCrossPlatformPath(item) &&
      !seen.has(item)
    ) {
      seen.add(item)
      out.push(item)
      if (out.length >= MAX_DELETED_WORKSPACE_PRIOR_PATHS) {
        break
      }
    }
  }
  return out.length > 0 ? out : undefined
}

export function normalizeCapturedDeletedWorkspaceSessions(
  value: unknown
): CapturedDeletedWorkspaceSession[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<string>()
  const out: CapturedDeletedWorkspaceSession[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const candidate = raw as Record<string, unknown>
    const agent = typeof candidate.agent === 'string' ? candidate.agent.trim() : ''
    const providerSessionId =
      typeof candidate.providerSessionId === 'string' ? candidate.providerSessionId.trim() : ''
    if (
      !agent ||
      !providerSessionId ||
      agent.length > MAX_CAPTURED_FIELD_LENGTH ||
      providerSessionId.length > MAX_CAPTURED_FIELD_LENGTH
    ) {
      continue
    }
    const key = `${agent}\0${providerSessionId}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    out.push({ agent, providerSessionId })
    if (out.length >= MAX_DELETED_WORKSPACE_CAPTURED_SESSIONS) {
      break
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
  const byId = new Map<string, DeletedWorkspaceFolderTombstone>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const candidate: Record<string, unknown> = raw
    if (
      typeof candidate.path !== 'string' ||
      !isAbsoluteCrossPlatformPath(candidate.path) ||
      typeof candidate.worktreeId !== 'string' ||
      candidate.worktreeId.length === 0 ||
      typeof candidate.removedAt !== 'number' ||
      !Number.isFinite(candidate.removedAt)
    ) {
      continue
    }
    const priorPaths = normalizePriorPaths(candidate.path, candidate.priorPaths)
    const capturedSessions = normalizeCapturedDeletedWorkspaceSessions(candidate.capturedSessions)
    byId.set(candidate.worktreeId, {
      path: candidate.path,
      ...(priorPaths ? { priorPaths } : {}),
      ...(capturedSessions ? { capturedSessions } : {}),
      worktreeId: candidate.worktreeId,
      removedAt: candidate.removedAt
    })
  }
  return [...byId.values()]
    .sort((left, right) => left.removedAt - right.removedAt)
    .slice(-MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES)
}

export function appendDeletedWorkspaceFolderTombstone(
  existing: readonly DeletedWorkspaceFolderTombstone[] | undefined,
  entry: DeletedWorkspaceFolderTombstone,
  now = entry.removedAt,
  options?: { preserveExisting?: boolean }
): DeletedWorkspaceFolderTombstone[] {
  const cutoff = now - DELETED_WORKSPACE_FOLDER_TOMBSTONE_MAX_AGE_MS
  const active = (existing ?? []).filter(
    (item) => Number.isFinite(item.removedAt) && item.removedAt >= cutoff
  )
  const previous = active.find((item) => item.worktreeId === entry.worktreeId)
  const mergedPriorPaths = normalizePriorPaths(entry.path, [
    ...(previous?.priorPaths ?? []),
    ...(entry.priorPaths ?? [])
  ])
  const mergedCapturedSessions = normalizeCapturedDeletedWorkspaceSessions([
    ...(previous?.capturedSessions ?? []),
    ...(entry.capturedSessions ?? [])
  ])
  const nextEntry: DeletedWorkspaceFolderTombstone =
    options?.preserveExisting && previous
      ? {
          ...previous,
          ...(mergedPriorPaths ? { priorPaths: mergedPriorPaths } : {}),
          ...(mergedCapturedSessions ? { capturedSessions: mergedCapturedSessions } : {})
        }
      : {
          path: entry.path,
          ...(mergedPriorPaths ? { priorPaths: mergedPriorPaths } : {}),
          ...(mergedCapturedSessions ? { capturedSessions: mergedCapturedSessions } : {}),
          worktreeId: entry.worktreeId,
          removedAt: entry.removedAt
        }
  const kept = active.filter((item) => item.worktreeId !== entry.worktreeId)
  kept.push(nextEntry)
  kept.sort((left, right) => left.removedAt - right.removedAt)
  return kept.slice(-MAX_DELETED_WORKSPACE_FOLDER_TOMBSTONES)
}
