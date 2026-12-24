import { getWorkspaceStatus } from '../../workspace/status/workspace-statuses'
import type { WorkspaceSortBy } from '../../workspace-view/workspace-row-sort'
import type { WorkspaceStatus, WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import type { WorktreeGroupBy } from '../row-types'

const DONE_STATUS_ID: WorkspaceStatus = 'completed'

export type StatusLaneView = {
  groupBy: WorktreeGroupBy
  sortBy: WorkspaceSortBy
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}

/** Agent activity shows the Done lane newest first. Done rows only trade places with each other, so the
 *  other lanes keep attention priority. */
export function withDoneLaneByRecency<Row extends Pick<Worktree, 'workspaceStatus'>>(
  sorted: Row[],
  view: StatusLaneView,
  compareRecent: (a: Row, b: Row) => number
): Row[] {
  if (view.groupBy !== 'workspace-status' || view.sortBy !== 'smart') {
    return sorted
  }
  const isDone = (row: Row): boolean =>
    getWorkspaceStatus(row, view.workspaceStatuses) === DONE_STATUS_ID
  const done = sorted.filter(isDone).sort(compareRecent)
  let next = 0
  return done.length > 1 ? sorted.map((row) => (isDone(row) ? done[next++]! : row)) : sorted
}
