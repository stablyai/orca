import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'

const NONE: ReadonlySet<string> = new Set()

/** Antigravity takes a message mid-turn at once but reads it only between its model replies. */
export function structuredAgentSessionUnreadSteers(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): ReadonlySet<string> {
  const pending = submissions.filter(({ dispatchState }) => dispatchState === 'pending')
  if (pending.length === 0) {
    return NONE
  }
  const sent = new Set(pending.map((each) => agentJournalSubmissionKey(each.clientMessageId)))
  const unread = items.filter(({ itemId, turnScope }) => {
    if (!sent.has(itemId) || turnScope?.kind !== 'turn') {
      return false
    }
    const turn = parseAgentJournalItemKey(turnScope.turnItemId)
    return turn?.provider === 'legacy' && turn.agent === 'antigravity'
  })
  return new Set(unread.map(({ itemId }) => itemId))
}
