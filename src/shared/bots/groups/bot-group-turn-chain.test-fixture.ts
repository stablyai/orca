import { agentJournalSubmissionKey } from '../../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../agent-session/journal/agent-session-journal-types'

/** A chat's turns, oldest first: each names the send that opened it, or null for a turn the agent
 *  woke itself in (its record names itself, as Claude's resumed turns do). */
export function botGroupTurnChain(openers: readonly (string | null)[]) {
  const items: AgentJournalRenderItem[] = []
  const submissions: AgentJournalSubmission[] = []
  const add = (itemId: string, body: AgentJournalRenderItem['body']) =>
    items.push({ itemId, sequence: items.length + 1, revision: 1, observedAt: 1, body })
  openers.forEach((opener, at) => {
    const turnItemId = `turn-${at}`
    if (opener) {
      add(agentJournalSubmissionKey(opener), {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: opener }]
      })
      submissions.push({
        clientMessageId: opener,
        fence: 1,
        payloadFingerprint: opener,
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null,
        submittedAt: 1,
        resolvedAt: 2,
        answeredInTurn: { turnItemId, via: 'start' }
      })
    }
    add(turnItemId, {
      kind: 'turn',
      turnId: String(at),
      state: 'completed',
      userItemId: opener ? agentJournalSubmissionKey(opener) : turnItemId
    })
  })
  return { items, submissions }
}
