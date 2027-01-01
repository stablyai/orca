import {
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from '../../agent-status/lifecycle/agent-main-agent-verdict'
import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import { foldBotStatus } from './bot-row-status'

export const BOT_SEARCH_STATUSES = ['needsYou', 'working', 'failed', 'idle', 'paused'] as const
export type BotSearchStatus = (typeof BOT_SEARCH_STATUSES)[number]

export type BotSearchStatusInput = {
  /** Its home's own status, which leaves failures out. */
  status: WorktreeStatus
  paused: boolean
  /** Its latest turn failed (`botLatestTurn`). */
  failed: boolean
  /** A down host's live status is only its last known one. */
  hostDown: boolean
  /** Items or a paired server wait on the owner. */
  itemsNeedYou: boolean
  workerStatuses: readonly WorktreeStatus[]
}

/** Every status that fits a bot: a failed one whose worker still runs is both, and so is a paused one
 *  finishing its turn. */
export function botSearchStatuses(input: BotSearchStatusInput): BotSearchStatus[] {
  const paused: BotSearchStatus[] = input.paused ? ['paused'] : []
  if (input.hostDown) {
    return paused
  }
  // A paused bot's row leaves out its items and workers.
  const live = [input.status, ...(input.paused ? [] : input.workerStatuses)].map((status) =>
    foldBotStatus(status, input.paused)
  )
  const found: BotSearchStatus[] = []
  if (live.includes('permission') || (input.itemsNeedYou && !input.paused)) {
    found.push('needsYou')
  }
  if (live.includes('working')) {
    found.push('working')
  }
  if (input.failed && !input.paused) {
    found.push('failed')
  }
  found.push(...paused)
  return found.length > 0 ? found : ['idle']
}

/** Whether a failed turn is all there is to a bot: nothing of it runs or waits on the owner. */
export function restsOnFailedTurn(input: BotSearchStatusInput): boolean {
  const [first, ...rest] = botSearchStatuses(input)
  return first === 'failed' && rest.length === 0
}

type Turn = AgentMainAgentVerdictSource & { stateStartedAt: number; sessionBoundary?: boolean }

/** A bot's newest turn, in its Chat, a side chat or a thread: whether it failed, and whether the failed
 *  turn's subagents still run. */
export function botLatestTurn(
  chat: Turn | undefined,
  others: readonly Turn[],
  chatStartedAt = 0
): { failed: boolean; running: boolean } {
  // Those that ended before the Chat began belong to the old conversation, as in the row's line.
  // A done turn's `stateStartedAt` is when it ended; a reconnect restamps `updatedAt`.
  const turns = [
    // A manual compact stamps the chat pane's entry as a session boundary, which is no turn.
    ...(chat && !chat.sessionBoundary ? [chat] : []),
    // An empty chat has had no turn.
    ...others.filter((turn) => !turn.sessionBoundary && turn.stateStartedAt > chatStartedAt)
  ]
  const live = turns.filter((turn) => turn.state !== 'done')
  // Work going on anywhere is newer than any finished turn.
  const failed =
    live.length > 0
      ? live.every((turn) => agentVerdictDisplayMark(turn) === 'failed')
      : turns.length > 0 &&
        agentVerdictDisplayMark(
          turns.reduce((a, b) => (b.stateStartedAt > a.stateStartedAt ? b : a))
        ) === 'failed'
  return { failed, running: failed && live.some((turn) => turn.state === 'working') }
}
