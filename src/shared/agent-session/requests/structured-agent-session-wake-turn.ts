// A background task's notification can wake the agent into a turn that ends at once with no output
// (Claude does this after a usage limit). It answers nothing, so continuation cuts see through it.

import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../lifecycle/records/agent-session-turn-record'

/** A successful root turn the agent opened itself: its user anchor is its own lifecycle row. */
export function isStructuredAgentSessionWakeTurn(
  item: Pick<AgentJournalRenderItem, 'itemId' | 'body'>
): boolean {
  const turn = readAgentJournalTurn(item.body)
  return (
    turn?.userItemId === item.itemId &&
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
