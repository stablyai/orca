import {
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from '../../agent-status/lifecycle/agent-main-agent-verdict'
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import { foldBotStatus } from './bot-row-status'

export const BOT_SEARCH_STATUSES = ['needsYou', 'working', 'failed', 'idle', 'paused'] as const
export type BotSearchStatus = (typeof BOT_SEARCH_STATUSES)[number]

/** The statuses a search result shows; a paused bot still finishing its turn is both. */
export function botSearchStatuses(input: {
  status: WorktreeStatus
  paused: boolean
  /** Its latest turn failed (`botLatestTurnFailed`). */
  failed: boolean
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
  if (input.paused) {
    return paused
  }
  return [input.failed ? 'failed' : 'idle']
}

type Turn = AgentMainAgentVerdictSource & { stateStartedAt: number }

/** Whether a bot's newest turn, in its Chat or a thread, failed and nothing runs there since. */
export function botLatestTurnFailed(
  chat: Turn | undefined,
  threads: readonly Turn[],
  chatStartedAt = 0
): boolean {
  // Those that ended before the Chat began belong to the old conversation, as in the row's line.
  // A done turn's `stateStartedAt` is when it ended; a reconnect restamps `updatedAt`.
  const turns = [
    ...(chat ? [chat] : []),
    ...threads.filter((t) => t.stateStartedAt > chatStartedAt)
  ]
  const [first, ...rest] = turns
  if (!first || turns.some((turn) => turn.state !== 'done')) {
    return false
  }
  const newest = rest.reduce((a, b) => (b.stateStartedAt > a.stateStartedAt ? b : a), first)
  return agentVerdictDisplayMark(newest) === 'failed'
}
