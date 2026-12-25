// A background task's notification can wake the agent into a turn that ends at once with no output
// (Claude does this after a usage limit). It answers nothing, so continuation cuts see through it.

import type { AgentJournalTurnLifecycle } from '../journal/agent-journal-turn-lifecycle'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../lifecycle/records/agent-session-turn-record'

/** A successful root turn the agent opened itself: its user anchor is its own lifecycle row. */
export function isStructuredAgentSessionWakeTurn(
  turnItemId: string,
  turn: AgentJournalTurnLifecycle | null
): boolean {
  return (
    turn?.userItemId === turnItemId &&
    turn.state === 'completed' &&
    readAgentJournalTurnOutcome(turn) === 'success'
  )
}

/** The only rows a wake turn may hold and still be no agent work: the task's own notices. */
export function isStructuredAgentSessionWakeNoticeRow(
  item: Pick<AgentJournalRenderItem, 'body'>
): boolean {
  return item.body.kind === 'message' && item.body.role === 'system'
}
