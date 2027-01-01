import type { AgentJournalSubmission } from '../journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../requests/agent-session-queued-message-wire'
import { handedOffQueuedMessageIds } from './structured-agent-session-draft-hand-off'
import type { StructuredAgentSessionOptimisticMessage } from './structured-agent-session-message-projection'
import { queuedMessageSteersIn } from './structured-agent-session-queued-cards'

/** Steers the running turn has yet to take in read as sent messages, as when the host steers at once. */
export function steeringQueuedMessageEchoes(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submissions: readonly AgentJournalSubmission[],
  pending: readonly Pick<StructuredAgentSessionOptimisticMessage, 'clientMessageId' | 'queuedAt'>[],
  session: { agentWorking: boolean; queuePaused: boolean }
): StructuredAgentSessionOptimisticMessage[] {
  const steering = (queuedMessages ?? []).filter((message) =>
    queuedMessageSteersIn(message, session)
  )
  if (steering.length === 0) {
    return []
  }
  const handedOff = handedOffQueuedMessageIds(
    submissions.filter((submission) => submission.dispatchState !== 'rejected')
  )
  const sentAt = new Map(pending.map((entry) => [entry.clientMessageId, entry.queuedAt]))
  return steering
    .filter((message) => !handedOff.has(message.messageId))
    .sort((left, right) => left.position - right.position)
    .map((message) => ({
      clientMessageId: message.messageId,
      body: message.body,
      queuedAt: sentAt.get(message.messageId) ?? null,
      phase: 'recorded',
      steers: true
    }))
}
