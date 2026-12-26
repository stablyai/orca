import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import {
  isStructuredAgentSessionCommandEntry,
  isStructuredAgentSessionCommandTurn,
  type AgentJournalBodyLookup
} from '../requests/structured-agent-session-command-entry'
import { isUnansweredStructuredAgentSessionDispatch } from '../requests/structured-agent-session-unanswered-dispatch'

/** Host operational projections scope current generations; clients without scope retain legacy running-turn/pending-prompt/unanswered-send reads. */
export type StructuredAgentSessionWorkScope = {
  /** Whether the live generation's execution produced this item. */
  isCurrentItem: (itemId: string) => boolean
  /** Owed by the live generation, or accepted but not yet handed over. */
  owesSend: (submission: AgentJournalSubmission) => boolean
}

function owedSendRule(
  currentFence?: number | null,
  scope?: StructuredAgentSessionWorkScope
): (submission: AgentJournalSubmission) => boolean {
  return (
    scope?.owesSend ??
    ((submission) => isUnansweredStructuredAgentSessionDispatch(submission, currentFence))
  )
}

/** Share the main-agent Working/Stop rule: running turn or unanswered send, scoped by the host projection when available. */
export function isStructuredAgentSessionMainAgentWorking(
  activeTurnId: string | null,
  submissions: readonly AgentJournalSubmission[],
  currentFence?: number | null,
  scope?: StructuredAgentSessionWorkScope
): boolean {
  return activeTurnId !== null || submissions.some(owedSendRule(currentFence, scope))
}

/** For a working main agent: whether its turn and every owed send are conversation commands, not user requests. */
export function isStructuredAgentSessionCommandOnlyWork(
  activeTurn: AgentJournalTurnLifecycle | null,
  submissions: readonly AgentJournalSubmission[],
  bodyOf: AgentJournalBodyLookup,
  currentFence?: number | null,
  scope?: StructuredAgentSessionWorkScope
): boolean {
  if (activeTurn && !isStructuredAgentSessionCommandTurn(activeTurn, bodyOf)) {
    return false
  }
  const owesSend = owedSendRule(currentFence, scope)
  return submissions.every(
    (send) =>
      !owesSend(send) ||
      isStructuredAgentSessionCommandEntry(bodyOf(agentJournalSubmissionKey(send.clientMessageId)))
  )
}
