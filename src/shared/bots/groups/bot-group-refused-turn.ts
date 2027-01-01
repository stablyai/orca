import { readWholeAgentSessionFailureFact } from '../../agent-session/failures/agent-session-failure'
import type { AgentSessionWriteNoticePart } from '../../agent-session/failures/agent-session-write-notice-copy'
import { structuredAgentSessionRejectionParts } from '../../agent-session/failures/structured-agent-session-rejection-words'
import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import { dispatchWasWithdrawn } from '../../agent-session/requests/structured-agent-session-dispatch-rejection'
import {
  queuedMessageCardNeedsAttention,
  type QueuedMessageCard
} from '../../agent-session/view/structured-agent-session-queued-cards'

/** The refusal a turn's message ended with; none while Orca still sends the message again by itself. */
export function botGroupTurnRefusal(
  operationId: string,
  submission: AgentJournalSubmission | undefined,
  queued: {
    holds: (messageId: string) => boolean
    cards: readonly Pick<QueuedMessageCard, 'messageId' | 'state' | 'pausedReason'>[]
  }
): AgentJournalSubmission | null {
  if (submission?.dispatchState !== 'rejected') {
    return null
  }
  const returned = queued.cards.some(
    (card) => card.messageId === operationId && queuedMessageCardNeedsAttention(card)
  )
  return queued.holds(operationId) && !returned ? null : submission
}

/** Why the message was refused, for the client's own words; none when it was taken back. */
export function botGroupRefusalParts(
  refused: AgentJournalSubmission,
  agentName: string
): AgentSessionWriteNoticePart[] {
  return dispatchWasWithdrawn(refused)
    ? []
    : structuredAgentSessionRejectionParts(
        refused.reason,
        'send',
        readWholeAgentSessionFailureFact(refused.rejection),
        { agentName }
      )
}
