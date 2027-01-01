import type { AgentJournalSubmission } from '../../agent-session/journal/agent-session-journal-types'
import {
  queuedMessageCardNeedsAttention,
  type QueuedMessageCard
} from '../../agent-session/view/structured-agent-session-queued-cards'

/** The refusal a turn's message ended with; none while Orca still sends the message again by itself. */
export function botGroupTurnRefusal(
  operationId: string,
  submissions: readonly AgentJournalSubmission[],
  queued: {
    holds: (messageId: string) => boolean
    cards: readonly Pick<QueuedMessageCard, 'messageId' | 'state' | 'pausedReason'>[]
  }
): AgentJournalSubmission | null {
  // Each new attempt of a queued message comes after the refused one.
  const submission = submissions.findLast(
    (item) => item.clientMessageId === operationId || item.queuedMessageId === operationId
  )
  if (submission?.dispatchState !== 'rejected') {
    return null
  }
  const returned = queued.cards.some(
    (card) => card.messageId === operationId && queuedMessageCardNeedsAttention(card)
  )
  return queued.holds(operationId) && !returned ? null : submission
}
