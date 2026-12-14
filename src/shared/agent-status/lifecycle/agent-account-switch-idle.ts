import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { agentTurnEndedUncleanly } from './agent-main-agent-verdict'

type IdleRow = Pick<
  AgentStatusEntry,
  | 'state'
  | 'stateStartedAt'
  | 'turnStartedAt'
  | 'agentType'
  | 'interrupted'
  | 'mainAgent'
  | 'subagents'
  | 'orchestration'
> & { stateHistory?: AgentStatusEntry['stateHistory'] }

export function lastInputBlocksHibernation(
  entry: Pick<AgentStatusEntry, 'state' | 'stateStartedAt' | 'stateHistory'>,
  inputAt: number
): boolean {
  // Working-segment input and the open done tail may contain drafts; waiting/blocked or completed done-segment input was consumed. Check history too, and resolve boundary ties toward keeping the PTY alive.
  if (inputAt >= entry.stateStartedAt) {
    if (entry.state === 'working' || entry.state === 'done') {
      return true
    }
    if (inputAt > entry.stateStartedAt) {
      return false
    }
  }
  for (let i = entry.stateHistory.length - 1; i >= 0; i--) {
    const past = entry.stateHistory[i]
    if (!past || inputAt < past.startedAt) {
      continue
    }
    if (past.state === 'working') {
      return true
    }
    if (inputAt > past.startedAt) {
      return false
    }
  }
  return false
}

// Why: provider done hooks can fire mid-Dispatch; only runtime-confirmed settlement makes sleep safe.
export const hasUnsettledOrUnknownDispatch = ({
  orchestration
}: Pick<AgentStatusEntry, 'orchestration'>): boolean =>
  orchestration
    ? !['completed', 'failed', 'circuit_broken'].includes(orchestration.dispatchStatus ?? '')
    : false

/** An account switch restarts a session unasked only after a clean turn end with no children,
 *  dispatch, remote viewer or unsent draft; anything unknown counts as busy. */
export function isIdleForAccountSwitch(
  row: IdleRow | undefined,
  agent: string,
  lastInputAt: number | null,
  shownRemotely: boolean
): boolean {
  return (
    row !== undefined &&
    row.agentType === agent &&
    row.state === 'done' &&
    !agentTurnEndedUncleanly(row) &&
    !row.subagents?.length &&
    !hasUnsettledOrUnknownDispatch(row) &&
    !shownRemotely &&
    (lastInputAt === null || !inputMayBeDraft(row, lastInputAt))
  )
}

// Without state history, only input strictly before the finished turn opened was consumed by it.
function inputMayBeDraft(row: IdleRow, inputAt: number): boolean {
  return row.stateHistory
    ? lastInputBlocksHibernation({ ...row, stateHistory: row.stateHistory }, inputAt)
    : row.turnStartedAt === undefined || inputAt >= row.turnStartedAt
}
