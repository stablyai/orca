import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import type { NativeChatSteerMarks } from '../../native-chat/native-chat-steer-marks'
import { isStructuredAgentSessionStopNote } from './structured-agent-session-stop-note-identity'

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
  const stopped = (turn: string): boolean =>
    items.some(
      ({ itemId, turnScope }) =>
        turnScope?.kind === 'turn' &&
        turnScope.turnItemId === turn &&
        isStructuredAgentSessionStopNote(itemId)
    )
  const unread = items.filter(({ itemId, turnScope }) => {
    if (!sent.has(itemId) || turnScope?.kind !== 'turn') {
      return false
    }
    const turn = parseAgentJournalItemKey(turnScope.turnItemId)
    return (
      turn?.provider === 'legacy' && turn.agent === 'antigravity' && !stopped(turnScope.turnItemId)
    )
  })
  return new Set(unread.map(({ itemId }) => itemId))
}

/** The marks on each sent message's row; one the agent can take now is one it has yet to read. */
export function structuredAgentSessionSteerMarks(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): (itemId: string, submission: AgentJournalSubmission) => NativeChatSteerMarks {
  const unread = structuredAgentSessionUnreadSteers(items, submissions)
  return (itemId, { sendNow, clientMessageId }) => ({
    ...(sendNow || unread.has(itemId) ? { unreadSteer: true } : {}),
    ...(sendNow ? { sendNowId: clientMessageId } : {})
  })
}
