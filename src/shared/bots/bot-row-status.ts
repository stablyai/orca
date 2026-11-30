import {
  rankWorktreeStatus,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../worktree/row-display/worktree-status-rollup'

/** A bot row shows working, needs you, available (green), paused (grey), failed, or unconfirmed. */
export type BotRowStatus = Extract<
  WorktreeStatus,
  'working' | 'permission' | 'active' | 'inactive' | 'failed' | 'unconfirmed'
>

export function foldBotStatus(status: WorktreeStatus, paused: boolean): BotRowStatus {
  if (status === 'permission') {
    return 'permission'
  }
  if (status === 'working' || status === 'monitoring') {
    return 'working'
  }
  if (status === 'failed' || status === 'unconfirmed') {
    return status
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
