import type { BotAvatarPose } from '../../bot-avatar'
import {
  rankWorktreeStatus,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../../worktree/row-display/worktree-status-rollup'

/** A bot row shows four states: working, needs you, available (green), or paused (grey). */
export type BotRowStatus = Extract<WorktreeStatus, 'working' | 'permission' | 'active' | 'inactive'>

export function foldBotStatus(status: WorktreeStatus, paused: boolean): BotRowStatus {
  if (status === 'permission') {
    return 'permission'
  }
  if (status === 'working' || status === 'monitoring') {
    return 'working'
  }
  return paused ? 'inactive' : 'active'
}

/** Which animation the bot's picture plays. Live work beats a waiting item; a paused bot rests. */
export function botRowPose(
  status: BotRowStatus,
  { needsYou, unread }: { needsYou: boolean; unread: boolean }
): BotAvatarPose | null {
  if (status === 'permission') {
    return 'needsYou'
  }
  if (status === 'working') {
    return 'working'
  }
  if (status === 'inactive') {
    return null
  }
  return needsYou ? 'needsYou' : unread ? 'done' : null
}

/** Bot rows fold `failed` to idle, so a failure in another chat must not hide live work. */
export function rankBotHomeStatus(
  heuristic: WorktreeStatus,
  flags: Partial<AgentPaneActivityFlags>
): WorktreeStatus {
  return rankWorktreeStatus(heuristic, { ...flags, hasFailed: false })
}
