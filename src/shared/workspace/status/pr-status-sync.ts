import type { PRGroupKey } from '../../workspace-view/workspace-pr-groups'
import type { WorkspaceStatus, WorkspaceStatusDefinition } from '../../worktree/types'

/** The board column each PR lane moves a workspace to; closed without merge may be unfinished, so it stays put. */
export const PR_LANE_WORKSPACE_STATUS = {
  'in-progress': 'in-progress',
  'in-review': 'in-review',
  done: 'completed',
  closed: null
} as const satisfies Record<PRGroupKey, WorkspaceStatus | null>

export type PRStatusSyncSettings = {
  /** Host-owned; absent means off. */
  syncWorkspaceStatusFromPR?: boolean
}

export type PRStatusSyncRow = {
  worktreeId: string
  status: WorkspaceStatus
  /** The PR lane this workspace last acted on, persisted so a restart is not mistaken for a change. */
  syncedLane: PRGroupKey | undefined
  /** Null when no PR is known: never moves the card, never records a lane. */
  lane: PRGroupKey | null
}

export type PRStatusSyncWrite = {
  worktreeId: string
  prStatusSyncLane: PRGroupKey
  /** Absent when the lane moves nothing, the host has no such column or the card is already there. */
  workspaceStatus?: WorkspaceStatus
}

/** Only a PR lane change moves a card, so a manual move stands until the PR changes again. */
export function planPRStatusSync(
  rows: readonly PRStatusSyncRow[],
  statuses: readonly WorkspaceStatusDefinition[]
): PRStatusSyncWrite[] {
  const columns = new Set(statuses.map((status) => status.id))
  const writes: PRStatusSyncWrite[] = []
  for (const { worktreeId, status, syncedLane, lane } of rows) {
    if (lane === null || lane === syncedLane) {
      continue
    }
    const target = PR_LANE_WORKSPACE_STATUS[lane]
    writes.push(
      target && columns.has(target) && target !== status
        ? { worktreeId, prStatusSyncLane: lane, workspaceStatus: target }
        : { worktreeId, prStatusSyncLane: lane }
    )
  }
  return writes
}
