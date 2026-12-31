import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import { foldBotStatus } from './bot-row-status'

export const BOT_SEARCH_STATUSES = ['needsYou', 'working', 'idle', 'paused'] as const
export type BotSearchStatus = (typeof BOT_SEARCH_STATUSES)[number]

/** The statuses a search result shows; a paused bot still finishing its turn is both. */
export function botSearchStatuses(input: {
  status: WorktreeStatus
  paused: boolean
  /** A down host's live status is only its last known one. */
  hostDown: boolean
}): BotSearchStatus[] {
  const paused: BotSearchStatus[] = input.paused ? ['paused'] : []
  if (input.hostDown) {
    return paused
  }
  const live = foldBotStatus(input.status, input.paused)
  if (live === 'permission') {
    return ['needsYou', ...paused]
  }
  if (live === 'working') {
    return ['working', ...paused]
  }
  return input.paused ? paused : ['idle']
}
