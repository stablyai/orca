import { agentJournalItemKey } from '../journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../journal/agent-session-journal-identity'

/** Submission-keyed command turn; the queue retains refused cards until this turn records why. */
export function structuredAgentSessionCommandTurnIdentity(
  clientMessageId: string
): AgentJournalItemIdentity {
  return { provider: 'orca', clientMessageId: `command-turn:${clientMessageId}` }
}

/** Stop/delivery gates recognize command turns by the compact: prefix. */
export function structuredAgentSessionCommandTurn(clientMessageId: string): {
  identity: AgentJournalItemIdentity
  itemId: string
  turnId: string
  resultIdentity: AgentJournalItemIdentity
} {
  const identity = structuredAgentSessionCommandTurnIdentity(clientMessageId)
  return {
    identity,
    itemId: agentJournalItemKey(identity),
    turnId: `compact:${clientMessageId}`,
    resultIdentity: { provider: 'orca', clientMessageId: `command-result:${clientMessageId}` }
  }
}

export function isStructuredAgentSessionCommandTurnId(turnId: string): boolean {
  return turnId.startsWith('compact:')
}
