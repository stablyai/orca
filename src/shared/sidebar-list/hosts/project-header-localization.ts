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
        row.type === 'header' && row.hostRepos ? localizeListingHeader(row, hostId) : row
      )
    : [...rows]
}

// Its rows stay under it, so another host's row the filters force in (the active workspace) counts too.
function localizeListingHeader(
  row: Extract<Row, { type: 'header' }>,
  hostId: ExecutionHostId
): Extract<Row, { type: 'header' }> {
  const header = localizeProjectHeader(row, hostId)
  if (header === row) {
    return row
  }
  let { count } = header
  const worktreeIds = [...(header.worktreeIds ?? [])]
  for (const [otherHostId, otherCount] of row.hostWorktreeCounts ?? []) {
    if (otherHostId !== hostId) {
      count += otherCount
      worktreeIds.push(...(row.hostWorktreeIds?.get(otherHostId) ?? []))
    }
  }
  return { ...header, count, worktreeIds }
}
