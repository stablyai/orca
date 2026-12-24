import type { AgentSessionLatestTurn } from '../../agent-session/agent-session-wire'
import { isRootAgentJournalItem } from '../../agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalCardSubmission } from '../../agent-session/requests/agent-session-queued-submission'
import { latestNativeChatTurnSinceRequest } from '../transcript/continuation/native-chat-orca-stop-cut'

export type NativeChatCompletedReply = { itemId: string; revision: number }

/** The last words of the latest turn, once it ended well and while nothing was sent since. */
export function latestNativeChatCompletedReply(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  latestTurn?: AgentSessionLatestTurn | null
): NativeChatCompletedReply | null {
  const latest = latestNativeChatTurnSinceRequest(items, submissions, undefined, undefined, {
    countCommandTurns: true,
    latestTurn
  })
  // Older providers complete a turn without a verdict.
  if (
    !latest ||
    readAgentJournalTurn(latest.turnItem.body)?.state !== 'completed' ||
    (latest.verdict !== null && latest.verdict !== 'success')
  ) {
    return null
  }
  const reply = items.findLast(
    (item) =>
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === latest.turnItem.itemId &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'message' &&
      item.body.role === 'assistant' &&
      item.body.blocks.some((block) => block.type === 'text' && block.text.trim() !== '')
  )
  return reply ? { itemId: reply.itemId, revision: reply.revision } : null
}
