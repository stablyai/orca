import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { isOnlyQuietBotMarker, quietBotResultText } from '../bot-quiet-result'
import { nativeChatBotCardOf } from '../native-chat/bot-cards/native-chat-bot-card-kind'
import { isNativeChatAskCall } from '../native-chat/input/questions/native-chat-ask-row'
import type { NativeChatResolvedPrompt } from '../native-chat/input/questions/native-chat-resolution-receipt'
import {
  isBackgroundTaskBlock,
  isImageRefBlock,
  isSubagentBlock,
  isSubagentGroupBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '../native-chat/native-chat-orca-card'
import { nativeChatFullCommand } from '../native-chat/tools/native-chat-tool-input-text'
import { isImageOperation } from '../native-chat/transcript/images/native-chat-generated-image'
import { nativeChatDrawsOnlyQuietMarker } from '../native-chat/transcript/turns/native-chat-quiet-turns'
import { withoutNativeChatVisualDirectiveLines } from '../native-chat/visuals/native-chat-visual-directive'
import { completedGroupAnswer } from './bot-group-completed-reply'
import type { indexBotGroupJournal } from './bot-group-journal'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'

const answers = new WeakMap<
  readonly AgentJournalRenderItem[],
  ReturnType<typeof completedGroupAnswer>
>()
const receipts = new WeakMap<readonly AgentJournalRenderItem[], boolean>()

function turnAnswer(items: readonly AgentJournalRenderItem[]) {
  const cached = answers.get(items)
  if (cached !== undefined) {
    return cached
  }
  const answer = completedGroupAnswer(items)
  answers.set(items, answer)
  return answer
}

// The durable item note normally follows the command, but it may be outside the current window.
const ITEM_WRITE = /\borca\}?["']?\s+bot\s+item\s+(?:add|set|comment|done|cancel|link)\b/i

function showsRoomOutput(block: NativeChatBlock): boolean {
  switch (block.type) {
    case 'tool-call':
      return (
        block.state === 'failed' ||
        isNativeChatAskCall(block) ||
        ITEM_WRITE.test(nativeChatFullCommand(block.input) ?? '')
      )
    case 'tool-result':
      return block.isError === true
    case 'text':
      return (
        isImageOperation(block) ||
        block.tone === 'error' ||
        block.failure !== undefined ||
        nativeChatBotCardOf(block) !== null ||
        withoutNativeChatVisualDirectiveLines(block.text) !== block.text
      )
    case 'image-ref':
    case 'subagent':
    case 'subagent-group':
    case 'background-task':
      return (
        isImageRefBlock(block) ||
        isSubagentBlock(block) ||
        isSubagentGroupBlock(block) ||
        isBackgroundTaskBlock(block)
      )
  }
  return false
}

function keepsQuietTurn({ body, shortened }: AgentJournalRenderItem): boolean {
  switch (body.kind) {
    case 'turn':
      return false
    case 'message':
      return (shortened === true && body.role === 'assistant') || body.blocks.some(showsRoomOutput)
    case 'tool-call':
      return showsRoomOutput({ ...body, type: 'tool-call' })
    case 'status':
      return body.tone === 'error' || body.failure !== undefined
    case 'agent-handoff':
    case 'agent-start':
    case 'approval':
    case 'automation-run-not-started':
    case 'automation-saved':
    case 'bot-item-note':
    case 'diff':
    case 'question':
    case 'tool-added':
    case 'wait-ended':
      return true
  }
  return true
}

/** The desktop's native-chat projection must keep these rows even when the bot ended quietly. */
export function botGroupQuietTurnHasReceipts(items: readonly AgentJournalRenderItem[]): boolean {
  const answer = turnAnswer(items)
  if (!answer || !isOnlyQuietBotMarker(answer.lastProse)) {
    return false
  }
  const cached = receipts.get(items)
  if (cached !== undefined) {
    return cached
  }
  const hasReceipts = items.some(keepsQuietTurn)
  receipts.set(items, hasReceipts)
  return hasReceipts
}

/** An accepted answer survives a separate quiet suffix in the room's folded transcript. */
export function botGroupTurnWithoutQuietSuffix(
  items: readonly AgentJournalRenderItem[],
  messages: NativeChatMessage[],
  prompts: ReadonlyMap<string, NativeChatResolvedPrompt>
): NativeChatMessage[] {
  const answer = turnAnswer(items)
  if (!answer || !isOnlyQuietBotMarker(answer.lastProse) || !quietBotResultText(answer.prose)) {
    return messages
  }
  return messages.filter(
    (message) =>
      !nativeChatDrawsOnlyQuietMarker(message) ||
      message.agentId !== undefined ||
      prompts.has(message.id) ||
      isNativeChatOrcaCard(message) ||
      message.blocks.some(showsRoomOutput)
  )
}

type ReadTurnItems = ReturnType<typeof indexBotGroupJournal>
type RoomSessions = ReadonlyMap<string, { groupTurnItems: ReadTurnItems }>
const quietByReader = new WeakMap<ReadTurnItems, Map<string, boolean>>()

function quietItemTurn(items: readonly AgentJournalRenderItem[]): boolean {
  const answer = turnAnswer(items)
  return (
    answer?.hideableItemWake === true &&
    isOnlyQuietBotMarker(answer.prose) &&
    !botGroupQuietTurnHasReceipts(items)
  )
}

function quietItemOperation(turn: BotGroupTurn, sessions: RoomSessions): boolean {
  if (turn.frozenItems) {
    return quietItemTurn(turn.frozenItems)
  }
  const read = sessions.get(turn.sessionId)?.groupTurnItems
  if (!read) {
    return false
  }
  // A reader belongs to one session's immutable journal snapshot. Receipt-bearing worker IDs
  // are already kept visible, so this cache only owns operations without them.
  let quiet = quietByReader.get(read)
  if (!quiet) {
    quiet = new Map()
    quietByReader.set(read, quiet)
  }
  const known = quiet.get(turn.operationId)
  if (known !== undefined) {
    return known
  }
  const hidden = quietItemTurn(read(turn.operationId))
  quiet.set(turn.operationId, hidden)
  return hidden
}

/** A successful item wake can leave the timeline once its journal proves it had no room reply. */
export function botGroupQuietItemWake(message: BotGroupMessage, sessions: RoomSessions): boolean {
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
        turn.handedOff?.length ||
        turn.workerDispatchIds?.length
      ) {
        return false
      }
      return quietItemOperation(turn, sessions)
    })
  )
}

export function botGroupVisibleMessages(
  messages: readonly BotGroupMessage[],
  sessions: RoomSessions
): BotGroupMessage[] {
  return messages.filter((message) => !botGroupQuietItemWake(message, sessions))
}
