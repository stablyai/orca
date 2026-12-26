import { getWorkspaceStatus } from '../../workspace/status/workspace-statuses'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { WorkspaceSortBy } from '../../workspace-view/workspace-row-sort'
import type { WorkspaceStatus, WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import type { WorktreeGroupBy } from '../row-types'
import { EMPTY_ATTENTION_MAP } from './smart-attention-scan'
import { buildWorktreeComparator } from './smart-sort'

export const DONE_STATUS_ID: WorkspaceStatus = 'completed'

export type StatusLaneView = {
  groupBy: WorktreeGroupBy
  sortBy: WorkspaceSortBy
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}

/** The Done rows Agent activity by status lists newest first; every other view ranks none. */
export function recencyRankedDoneRows(rows: readonly Worktree[], view: StatusLaneView): Worktree[] {
  if (view.groupBy !== 'workspace-status' || view.sortBy !== 'smart') {
    return []
  }
  return rows.filter(
    (row) => !row.isArchived && getWorkspaceStatus(row, view.workspaceStatuses) === DONE_STATUS_ID
  )
}

/** Host identities for planSidebarRows' doneLaneOrder, by the window's own Recent rule at `now`. */
export function rankDoneLane(
  rows: readonly Worktree[],
  view: StatusLaneView,
  now: number
): string[] {
  return recencyRankedDoneRows(rows, view)
    .sort(buildWorktreeComparator('recent', new Map(), now, EMPTY_ATTENTION_MAP))
    .map(getWorktreeHostIdentity)
}

/** Sorts the Done lane by its own order; a row that joined since that sort leads until the next one. */
export function sortDoneLane(rows: Worktree[], doneLaneOrder: readonly string[]): void {
  const rankByIdentity = new Map(doneLaneOrder.map((identity, rank) => [identity, rank]))
  const rankByRow = new Map(
    rows.map((row) => [row, rankByIdentity.get(getWorktreeHostIdentity(row)) ?? -1])
  )
  rows.sort((a, b) => rankByRow.get(a)! - rankByRow.get(b)!)
}
