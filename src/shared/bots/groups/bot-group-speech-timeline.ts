import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { rootAssistantProse } from '../../agent-session/requests/structured-agent-session-assistant-prose'
import { quietBotResultText } from '../../bot-quiet-result'
import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  botGroupCompletedReply,
  botGroupTurnReplyText,
  readBotGroupDisplayTurn,
  type BotGroupLiveReader,
  type BotGroupRemoteAsk,
  type BotGroupTurn
} from './bot-group'
import { botGroupPeerLine } from './bot-group-peer-line'
import type { BotGroupRoomRow } from './bot-group-room-order'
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

/** The journal supplies boundaries and timestamps, never additional words. Split only when
 *  the member's own messages reconstruct exactly the reply that the room can already read. */
function splitReply(line: Speech, items: readonly AgentJournalRenderItem[]): Speech[] {
  const turn = items.find((item) => item.body.kind === 'turn')
  const parts: Speech[] = []
  let length = 0
  for (let index = items.length - 1; turn && index >= 0 && length < line.text.length; index--) {
    const item = items[index]!
    const { body, turnScope } = item
    if (
      turnScope?.kind !== 'turn' ||
      turnScope.turnItemId !== turn.itemId ||
      body.kind !== 'message' ||
      body.role !== 'assistant' ||
      !body.blocks.every((block) => block.type === 'text')
    ) {
      continue
    }
    const text = quietBotResultText(rootAssistantProse(item)).trim()
    if (!text) {
      continue
    }
    const at = time(item.observedAt)
    if (!at || item.shortened || item.recovered || at > (parts.at(-1)?.at ?? line.at ?? Infinity)) {
      return [line]
    }
    length += text.length + (parts.length ? 2 : 0)
    parts.push({ ...line, id: `${line.id}:${item.itemId}`, at, text })
  }
  parts.reverse()
  return parts.map((part) => part.text).join('\n\n') === line.text ? parts : [line]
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
      if (openerKeepsTurn || turn.error) {
        continue
      }
      const completed = turn.reply === undefined ? botGroupCompletedReply(journalItems) : null
      const text = botGroupTurnReplyText(turn.reply ?? completed?.text, turn.answer)
      if (text?.trim()) {
        lines.push(
          ...splitReply(
            {
              id: `turn:${turn.operationId}`,
              at: time(turn.endedAt ?? completed?.completedAt),
              speaker: turn.botName,
              bot: savedSpeaker(turn),
              text
            },
            journalItems
          )
        )
      }
    }
    for (const remote of message.remoteAsks ?? []) {
      if (remote.reply?.kind === 'answer' && remote.reply.text.trim()) {
        lines.push({
          id: `remote:${remote.requestId}`,
          at: null,
          speaker: `${remote.name} (${remote.computer})`,
          bot: savedSpeaker(remote),
          text: remote.reply.text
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
