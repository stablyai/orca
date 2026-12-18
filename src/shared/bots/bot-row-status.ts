import {
  rankWorktreeStatus,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../worktree/row-display/worktree-status-rollup'

/** A bot row shows four states: working, needs you, available (green), or paused (grey). */
export type BotRowStatus = Extract<WorktreeStatus, 'working' | 'permission' | 'active' | 'inactive'>

export function foldBotStatus(
  status: WorktreeStatus,
  paused: boolean,
  workingElsewhere = false
): BotRowStatus {
  if (status === 'permission') {
    return 'permission'
  }
  if (status === 'working' || status === 'monitoring' || (!paused && workingElsewhere)) {
    return 'working'
  }
  return paused ? 'inactive' : 'active'
}

/** Bot rows fold `failed` to idle, so a failure in another chat must not hide live work. */
export function rankBotHomeStatus(
  heuristic: WorktreeStatus,
  flags: Partial<AgentPaneActivityFlags>
): WorktreeStatus {
  return rankWorktreeStatus(heuristic, { ...flags, hasFailed: false })
}
