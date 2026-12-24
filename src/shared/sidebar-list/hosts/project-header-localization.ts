import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'

/** A project header's copy for one host: that host's registration, count and workspaces. */
export function localizeProjectHeader(
  row: Extract<Row, { type: 'header' }>,
  hostId: ExecutionHostId
): Extract<Row, { type: 'header' }> {
  const { hostRepos, ...projectHeader } = row
  const repo = hostRepos?.get(hostId)
  if (!repo) {
    return row
  }
  return {
    ...projectHeader,
    repo,
    anchorRepo: row.repo,
    hostId,
    count: row.hostWorktreeCounts?.get(hostId) ?? 0,
    worktreeIds: row.hostWorktreeIds?.get(hostId) ?? []
  }
}

/** Rows that draw no host headers but all belong to `hostId`: headers still name that host's registration. */
export function localizeRowsToHost(
  rows: readonly Row[],
  hostId: ExecutionHostId | undefined
): Row[] {
  return hostId
    ? rows.map((row) =>
        row.type === 'header' && row.hostRepos ? localizeProjectHeader(row, hostId) : row
      )
    : [...rows]
}

/**
 * Flat rows localized to the one host with content, which they name as `localizedHostId`. An empty
 * group placed on another host names that host, so its fold is the one its own section shows.
 */
export function localizeSectionRows(
  rows: readonly Row[],
  hostId: ExecutionHostId | undefined,
  rowsByHostId: ReadonlyMap<ExecutionHostId, readonly Row[]> = new Map()
): { rows: Row[]; localizedHostId?: ExecutionHostId } {
  const localized = localizeRowsToHost(rows, hostId)
  if (!hostId) {
    return { rows: localized }
  }
  const headerKeysOf = (hostRows: readonly Row[] = []): string[] =>
    hostRows.flatMap((row) => (row.type === 'header' ? [row.key] : []))
  const contentKeys = new Set(headerKeysOf(rowsByHostId.get(hostId)))
  const placedHosts = new Map<string, ExecutionHostId>()
  for (const [otherHostId, hostRows] of rowsByHostId) {
    for (const key of headerKeysOf(hostRows)) {
      if (!contentKeys.has(key) && !placedHosts.has(key)) {
        placedHosts.set(key, otherHostId)
      }
    }
  }
  if (placedHosts.size === 0) {
    return { rows: localized, localizedHostId: hostId }
  }
  return {
    rows: localized.map((row) => {
      const placedHostId = row.type === 'header' ? placedHosts.get(row.key) : undefined
      return row.type === 'header' && placedHostId ? { ...row, hostId: placedHostId } : row
    }),
    localizedHostId: hostId
  }
}
