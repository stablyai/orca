import { readAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'

/** The failure row of the chat's newest turn, when the agent can go on after a plain message.
 *  Read from the end and only within that turn. */
export function continuableReplyRow(
  items: readonly AgentJournalRenderItem[],
  currentTurnItemId: string | null
): string | null {
  if (currentTurnItemId === null) {
    return null
  }
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const { body, itemId, turnScope } = items[index]!
    if (itemId === currentTurnItemId || (body.kind === 'message' && body.role === 'user')) {
      return null
    }
    if (body.kind !== 'status' || turnScope?.kind !== 'turn') {
      continue
    }
    const end = readAgentSessionFailureFact(body.failure)?.replyEnd
    if (turnScope.turnItemId === currentTurnItemId && end && end !== 'declined') {
      return itemId
    }
  }
  return null
}
