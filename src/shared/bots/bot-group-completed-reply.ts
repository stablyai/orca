import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../agent-session/requests/structured-agent-session-turn-reply'
import { isOnlyQuietBotMarker, quietBotResultText } from '../bot-quiet-result'
import { isImageOperation } from '../native-chat/transcript/images/native-chat-generated-image'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'

export function botGroupCompletedText(items: readonly AgentJournalRenderItem[]): string | null {
  return botGroupCompletedReply(items)?.text ?? null
}

/** A turn's finished reply (`text` cut for room history, `full` whole) and when it finished; null
 *  until it completes with text. */
export function botGroupCompletedReply(
  items: readonly AgentJournalRenderItem[]
): { text: string; full: string; completedAt: number | undefined } | null {
  const answer = completedGroupAnswer(items)
  if (!answer) {
    return null
  }
  const full = quietBotResultText(answer.prose)
  return full ? { text: full.slice(-16_000), full, completedAt: answer.completedAt } : null
}

function completedGroupAnswer(items: readonly AgentJournalRenderItem[]) {
  const turn = items.find((item) => item.body.kind === 'turn')
  if (turn?.body.kind !== 'turn' || turn.body.state !== 'completed') {
    return null
  }
  const outcome = readAgentJournalTurnOutcome(turn.body)
  if (outcome !== null && outcome !== 'success') {
    return null
  }
  return {
    prose: structuredAgentSessionTurnReply(items, turn.itemId).botProse,
    completedAt: turn.body.completedAt,
    hideableItemWake: outcome === 'success' && !turn.body.steered
  }
}

const quietWakeRows = new WeakMap<readonly AgentJournalRenderItem[], boolean>()

function quietItemTurn(items: readonly AgentJournalRenderItem[]): boolean {
  const known = quietWakeRows.get(items)
  if (known !== undefined) {
    return known
  }
  const answer = completedGroupAnswer(items)
  const quiet =
    answer?.hideableItemWake === true &&
    isOnlyQuietBotMarker(answer.prose) &&
    !items.some(({ body, shortened }) => {
      if (body.kind === 'message') {
        return (
          (shortened && body.role === 'assistant') ||
          body.blocks.some(
            (block) =>
              block.type === 'image-ref' ||
              isImageOperation(block) ||
              (block.type === 'text' && (block.tone === 'error' || block.failure !== undefined))
          )
        )
      }
      return (
        body.kind === 'question' ||
        body.kind === 'approval' ||
        (body.kind === 'status' && (body.tone === 'error' || body.failure !== undefined))
      )
    })
  quietWakeRows.set(items, quiet)
  return quiet
}

/** A successful item wake can leave the timeline once its journal proves it had no room reply. */
export function botGroupQuietItemWake(
  message: BotGroupMessage,
  readItems: (turn: BotGroupTurn) => readonly AgentJournalRenderItem[] | undefined
): boolean {
  return (
    message.fromItems === true &&
    message.author.kind === 'bot' &&
    !message.requester &&
    !message.answeredBy &&
    !message.mentioned &&
    !message.images?.length &&
    !message.remoteAsks?.length &&
    message.turns.length > 0 &&
    message.turns.every((turn) => {
      if (
        turn.revoked ||
        turn.error !== undefined ||
        turn.answer ||
        turn.mailed?.length ||
        turn.handedOff?.length
      ) {
        return false
      }
      const items = turn.frozenItems ?? readItems(turn)
      return items !== undefined && quietItemTurn(items)
    })
  )
}
