import type { WorktreeStatus } from '../worktree/row-display/worktree-status-rollup'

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
