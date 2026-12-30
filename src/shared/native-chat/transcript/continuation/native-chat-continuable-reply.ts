import { readAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'

/** The row that says why a failed turn, the chat's newest, ended early, when the agent can go on
 *  from there. Read from the end and only within that turn. */
export function continuableReplyRow(
  items: readonly AgentJournalRenderItem[],
  failedTurnItemId: string
): string | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const { body, itemId, turnScope } = items[index]!
    if (itemId === failedTurnItemId) {
      return null
    }
    if (
      body.kind === 'status' &&
      turnScope?.kind === 'turn' &&
      turnScope.turnItemId === failedTurnItemId
    ) {
      const end = readAgentSessionFailureFact(body.failure)?.replyEnd
      if (end && end !== 'declined') {
        return itemId
      }
    }
  }
  return null
}
