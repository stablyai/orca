import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { rootAssistantProse } from '../../agent-session/requests/structured-agent-session-assistant-prose'
import { quietBotAnswer, quietBotResultText } from '../../bot-quiet-result'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../native-chat/transcript/folding/native-chat-turn-fold'
import { createStructuredQuestionProjection } from '../../native-chat/transcript/messages/structured-agent-question-projection'
import { projectNativeChatTranscriptMessages } from '../../native-chat/transcript/native-chat-transcript-projection'
import { ellipsizeCodeUnits } from '../../text/surrogate-safe-text-slice'
import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  botGroupCompletedReply,
  botGroupTurnHasSavedEnd,
  withBotGroupTurnAnswer,
  botGroupTurnReplyText,
  readBotGroupDisplayTurn,
  type BotGroupLiveReader,
  type BotGroupRemoteAsk,
  type BotGroupTurn
} from './bot-group'
import { botGroupPeerLine } from './bot-group-peer-line'
import { isQuietBotGroupWake } from './bot-group-quiet-wake'
import { isOwnLine, type BotGroupRoomRow } from './bot-group-room-order'
import { isBotGroupPersonPost } from './bot-group-turn-takeovers'

type Speech = {
  id: string
  at: number | null
  speaker: string | null
  bot?: ReturnType<typeof savedSpeaker>
  text: string
  peer?: 'asked' | 'told'
}

// Use the identity saved with this reply, even if its name has since been reused.
function savedSpeaker(source: BotGroupTurn | BotGroupRemoteAsk) {
  const { botId: id, avatar, avatarColor, avatarOutfit } = source
  const remote = 'environmentId' in source
  return {
    id,
    name: remote ? source.name : source.botName,
    environmentId: remote ? source.environmentId : undefined,
    avatar,
    avatarColor,
    avatarOutfit
  }
}

const time = (value?: number) =>
  value !== undefined && value > 0 && Number.isFinite(new Date(value).getTime()) ? value : null

const questions = createStructuredQuestionProjection()

/** Use the room's collapsed conversation. A saved reply may be a page preview, but a
 *  conflicting journal or an explicitly silent turn must not supply additional words. */
function turnSpeech(turn: BotGroupTurn, items: readonly AgentJournalRenderItem[]): Speech[] {
  const header = items.find((item) => item.body.kind === 'turn')
  const body = header?.body.kind === 'turn' ? header.body : undefined
  const completed = turn.continuedBy || turn.revoked ? null : botGroupCompletedReply(items)
  const running = body?.state === 'running' && !botGroupTurnHasSavedEnd(turn)
  // A resumed turn still carries the end of the interrupted attempt.
  const at = running ? null : time(turn.endedAt ?? body?.completedAt)
  const line = {
    id: `turn:${turn.operationId}`,
    at,
    speaker: turn.botName,
    bot: savedSpeaker(turn)
  }
  const saved = turn.reply
  const fallback = botGroupTurnReplyText(saved, turn.answer)
  const original = fallback?.trim() ? [{ ...line, text: fallback }] : []
  if (
    !header ||
    !body ||
    turn.revoked ||
    turn.continuedBy ||
    body.steered ||
    body.outcome === 'superseded'
  ) {
    return original
  }
  const partial =
    (body.state === 'interrupted' ||
      body.outcome === 'cancellation' ||
      body.outcome === 'failure') &&
    saved == null
  const full = completed && quietBotResultText(completed.full)
  if (!running && !partial) {
    if (!full || !completed || turn.reply === null) {
      return original
    }
    // presentBotGroupPageTurn clips the already bounded history entry at 4,000 code units.
    const summary = quietBotResultText(completed.text)
    if (
      saved !== undefined &&
      saved !== full &&
      saved !== summary &&
      saved !== ellipsizeCodeUnits(summary, 4_000)
    ) {
      return original
    }
  }

  const { parts, timed } = visibleSpeech(turn, items, header.itemId, running, line)
  const shown = parts.map((part) => part.text).join('\n\n')
  const expected = saved && (full || saved)
  if (!shown || (expected && shown !== expected && !shown.endsWith(`\n\n${expected}`))) {
    return original
  }
  const text = botGroupTurnReplyText(shown, turn.answer) ?? shown
  return timed && shown === text ? parts : [{ ...line, text }]
}

function visibleSpeech(
  turn: BotGroupTurn,
  items: readonly AgentJournalRenderItem[],
  turnItemId: string,
  running: boolean,
  line: Omit<Speech, 'text'>
) {
  const { messages, receipts } = questions.transcript(items)
  const conversation = withBotGroupTurnAnswer(
    projectNativeChatTranscriptMessages(messages).filter((message) => message.role !== 'user'),
    turn
  )
  const rows = conversation.map((message) =>
    nativeChatTurnFoldRow(message, turn.operationId, receipts.get(message.id), true)
  )
  const { foldedRows } = nativeChatTurnFold({
    rows,
    settledTurnKeys: new Set(running ? [] : [turn.operationId]),
    expandedTurnKeys: new Set()
  })
  const byId = new Map(items.map((item) => [item.itemId, item]))
  const parts: Speech[] = []
  let timed = true
  for (const [index, row] of rows.entries()) {
    if (foldedRows.has(index) || !row.replyEnd || !row.draws) {
      continue
    }
    const { id, blocks } = conversation[index]!
    const item = byId.get(id)
    if (
      item?.turnScope?.kind !== 'turn' ||
      item.turnScope.turnItemId !== turnItemId ||
      item.body.kind !== 'message' ||
      item.body.role !== 'assistant' ||
      !item.body.blocks.every((block) => block.type === 'text')
    ) {
      continue
    }
    // Notifications may be hidden or unwrapped by the room projection.
    const prose = rootAssistantProse({ ...item, body: { ...item.body, blocks } })
    const text = quietBotAnswer(prose, {
      botAnswer: true,
      streaming: running && item.body.state !== 'completed',
      inActingTurn: false,
      inAutomationTurn: false
    }).words.trim()
    if (!text) {
      continue
    }
    const stamp = time(item.observedAt)
    if (
      !stamp ||
      item.shortened ||
      item.recovered ||
      stamp < (parts.at(-1)?.at ?? 0) ||
      stamp > (line.at ?? Infinity)
    ) {
      timed = false
    }
    parts.push({ ...line, id: `${line.id}:${item.itemId}`, at: stamp, text })
  }
  return { parts, timed }
}

/** A text-only view over the loaded room. Undated entries stay with the preceding line. */
export function botGroupSpeechTimeline(
  messages: readonly BotGroupRoomRow[],
  sessions: ReadonlyMap<string, { groupTurnItems: BotGroupLiveReader }>
): Speech[] {
  const lines: Speech[] = []
  for (const message of messages) {
    const at = time(message.createdAt)
    if (message.author.kind === 'owner' && isBotGroupPersonPost(message) && !message.command) {
      const text = stripSentImagePromptMarkers(message.text, message.images?.length ?? 0)
      if (text.trim()) {
        lines.push({ id: `post:${message.id}`, at, speaker: null, text })
      }
    }
    const peer = botGroupPeerLine(message)
    if (!message.mentioned && (peer?.kind === 'asked' || peer?.kind === 'told')) {
      lines.push({
        id: `peer:${message.id}`,
        at,
        speaker: peer.from,
        peer: peer.kind,
        text: peer.to
      })
    }
    for (const saved of message.turns) {
      const session = !saved.revoked ? sessions.get(saved.sessionId) : undefined
      const { turn, journalItems, openerKeepsTurn } = readBotGroupDisplayTurn(
        saved,
        session?.groupTurnItems
      )
      if (
        openerKeepsTurn ||
        (isOwnLine(message) && isQuietBotGroupWake(turn, journalItems, true))
      ) {
        continue
      }
      lines.push(...turnSpeech(turn, journalItems))
    }
    for (const remote of message.remoteAsks ?? []) {
      const text = remote.reply?.kind === 'answer' ? quietBotResultText(remote.reply.text) : ''
      if (text.trim()) {
        lines.push({
          id: `remote:${remote.requestId}`,
          at: null,
          speaker: `${remote.name} (${remote.computer})`,
          bot: savedSpeaker(remote),
          text
        })
      }
    }
  }
  let previous = 0
  return lines
    .map((line) => {
      previous = line.at ?? previous
      return { line, order: previous }
    })
    .sort((a, b) => a.order - b.order)
    .map(({ line }) => line)
}
