import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { isAgentSessionReplyBoundaryFrame } from '../../agent-session/journal/agent-session-reply-boundary'
import { readAgentJournalTurnOutcome } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import { hasOnlyPlainTextBlocks } from '../../agent-session/requests/structured-agent-session-assistant-prose'
import { structuredAgentSessionTurnReply } from '../../agent-session/requests/structured-agent-session-turn-reply'
import { journalItemHasSideEffects } from '../../agent-session/requests/tool-call-side-effects'
import { isAskUserQuestionTool } from '../../agent-status/lifecycle/agent-question-answered-intent'
import { isQuietBotResult } from '../../bot-quiet-result'
import type { BotGroupTurn } from './bot-group-schema'

export function isQuietBotGroupWake(
  turn: BotGroupTurn,
  items: readonly AgentJournalRenderItem[],
  detached?: true
): boolean {
  if (
    turn.answer !== undefined ||
    turn.error !== undefined ||
    turn.revoked ||
    turn.handedOff?.length ||
    turn.mailed?.length ||
    (detached && turn.reply?.trim() && !isQuietBotResult(turn.reply))
  ) {
    return false
  }
  const row = items.find(({ body }) => body.kind === 'turn')
  if (
    row?.body.kind !== 'turn' ||
    row.body.state !== 'completed' ||
    row.body.steered ||
    readAgentJournalTurnOutcome(row.body) !== 'success'
  ) {
    return false
  }
  const quietItems = items.every((item) => {
    const { body } = item
    if (body.kind === 'message') {
      return (
        body.role === 'user' ||
        ((body.role === 'assistant' || (body.role === 'reasoning' && body.state === 'completed')) &&
          item.turnScope?.kind === 'turn' &&
          item.turnScope.turnItemId === row.itemId &&
          !item.shortened &&
          hasOnlyPlainTextBlocks(body.blocks))
      )
    }
    return (
      item === row ||
      (body.kind === 'status' && isAgentSessionReplyBoundaryFrame(body.providerFrame)) ||
      (body.kind === 'tool-call' &&
        body.state === 'completed' &&
        !isAskUserQuestionTool(body.name) &&
        !journalItemHasSideEffects(body))
    )
  })
  if (!quietItems) {
    return false
  }
  const { botProse } = structuredAgentSessionTurnReply(items, row.itemId)
  return !botProse || isQuietBotResult(botProse)
}
