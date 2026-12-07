import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId
} from '../../execution-host/execution-host'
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

/** A project header under a several-host filter acts on a shown host's registration, never a filtered-out one. */
export function localizeProjectHeaderToShownHosts(
  row: Extract<Row, { type: 'header' }>,
  shownHostIds: readonly ExecutionHostId[],
  defaultHostId: ExecutionHostId
): Extract<Row, { type: 'header' }> {
  const shownHostRepos = new Map(
    [...(row.hostRepos ?? [])].filter(([hostId]) => shownHostIds.includes(hostId))
  )
  const hostIds = [...shownHostRepos.keys()]
  if (hostIds.length === 0) {
    const { hostRepos: _hiddenHostRepos, ...shownHeader } = row
    return shownHeader
  }
  if (hostIds.length === 1) {
    return localizeProjectHeader(row, hostIds[0])
  }
  // Several shown hosts: keep them all (Hide acts on each), anchored on a shown one.
  const shownRow = { ...row, hostRepos: shownHostRepos }
  if (hostIds.includes(getRepoExecutionHostIdOrDefault(row.repo, defaultHostId))) {
    return shownRow
  }
  const anchorHostId =
    hostIds.find((hostId) => (row.hostWorktreeCounts?.get(hostId) ?? 0) > 0) ?? hostIds[0]
  const repo = shownHostRepos.get(anchorHostId)
  return repo ? { ...shownRow, repo, anchorRepo: row.repo } : shownRow
}
