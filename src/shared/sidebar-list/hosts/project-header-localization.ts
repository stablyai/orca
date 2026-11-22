import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { Row } from '../row-types'

type HeaderRow = Extract<Row, { type: 'header' }>

/** A header placed under one host draws that host's registration's icon, not the merged header's cross-host pick. */
export function withHostOwnIcon(row: HeaderRow): HeaderRow {
  if (row.iconRepo === undefined || row.iconRepo === row.repo) {
    return row
  }
  const { iconRepo: _iconRepo, ...ownIconRow } = row
  return ownIconRow
}

/** A project header's copy for one host: that host's registration, icon, count and workspaces. */
export function localizeProjectHeader(row: HeaderRow, hostId: ExecutionHostId): HeaderRow {
  const { hostRepos, iconRepo: _iconRepo, ...projectHeader } = row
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
        row.type !== 'header'
          ? row
          : row.hostRepos
            ? localizeProjectHeader(row, hostId)
            : withHostOwnIcon(row)
      )
    : [...rows]
}
