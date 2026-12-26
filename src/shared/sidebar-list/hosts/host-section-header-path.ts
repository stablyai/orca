// Grouping headers waiting above a host section's next row: per-host copies and path keys.
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'

function localizePendingRowsForHost(
  rows: readonly Extract<Row, { type: 'header' }>[],
  hostId: ExecutionHostId
): Extract<Row, { type: 'header' }>[] {
  const localized: Extract<Row, { type: 'header' }>[] = []
  for (const row of rows) {
    if (!row.hostWorktreeCounts) {
      localized.push({ ...row, hostId })
      continue
    }
    const count = row.hostWorktreeCounts.get(hostId)
    if (count !== undefined && count > 0) {
      localized.push({
        ...row,
        count,
        hostId,
        worktreeIds: row.hostWorktreeIds?.get(hostId) ?? row.worktreeIds
      })
    }
  }
  return localized
}

function getPendingRowKey(row: Extract<Row, { type: 'header' }>): string {
  return `${row.key}:${row.count}:${row.worktreeIds?.join(',') ?? ''}`
}

/** A pending path's per-host copy and keys, rebuilt only when the path changes. */
export function createPendingPathCache() {
  // Why: path keys join worktree ids, so build them once per pending path and host, not per row.
  const pathByHostId = new Map<
    ExecutionHostId,
    { pending: readonly Row[]; rows: Extract<Row, { type: 'header' }>[]; keys: string[] }
  >()
  return (pending: readonly Extract<Row, { type: 'header' }>[], hostId: ExecutionHostId) => {
    let path = pathByHostId.get(hostId)
    if (path?.pending !== pending) {
      const rows = localizePendingRowsForHost(pending, hostId)
      path = { pending, rows, keys: rows.map(getPendingRowKey) }
      pathByHostId.set(hostId, path)
    }
    return path
  }
}

/** Each host's last emitted header path, so a sibling group repeats only what differs. */
export function createEmittedPathTracker() {
  const pathByHostId = new Map<ExecutionHostId, { keys: string[]; rows: Row[] }>()
  /** Appends what differs from the host's emitted path; returns the copies now above its rows. */
  const append = (
    hostRows: Row[],
    hostId: ExecutionHostId,
    localizedPendingRows: readonly Extract<Row, { type: 'header' }>[],
    path: string[]
  ): readonly Row[] => {
    const emitted = pathByHostId.get(hostId) ?? { keys: [], rows: [] }
    let shared = 0
    while (shared < path.length && path[shared] === emitted.keys[shared]) {
      shared += 1
    }
    if (shared === path.length && path.length === emitted.keys.length) {
      return emitted.rows
    }
    const added = localizedPendingRows.slice(shared)
    hostRows.push(...added)
    const rows = [...emitted.rows.slice(0, shared), ...added]
    pathByHostId.set(hostId, { keys: path, rows })
    return rows
  }
  return {
    append,
    /** Draws a pending path's first `length` rows unless they already sit above the host's
     *  current rows (e.g. as an earlier child's); returns the rows it added. */
    appendPrefix: (
      hostRows: Row[],
      hostId: ExecutionHostId,
      pendingPath: { rows: Extract<Row, { type: 'header' }>[]; keys: string[] },
      length: number
    ): readonly Row[] => {
      const path = pendingPath.keys.slice(0, length)
      const emitted = pathByHostId.get(hostId)?.keys ?? []
      if (path.every((key, index) => emitted[index] === key)) {
        return []
      }
      const drawnFrom = hostRows.length
      append(hostRows, hostId, pendingPath.rows.slice(0, length), path)
      return hostRows.slice(drawnFrom)
    }
  }
}

/** A project group's header (it names no host itself): its nesting depth, else null. */
export function getProjectGroupHeaderDepth(row: Row): number | null {
  return row.type === 'header' && row.projectGroup && !row.repo
    ? (row.projectGroupDepth ?? 0)
    : null
}
