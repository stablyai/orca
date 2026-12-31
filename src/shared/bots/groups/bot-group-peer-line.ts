import type { BotGroupMessage } from './bot-group-schema'

/** What a bot's room line says: who asked or told whom, or whose reply the asker read. */
export type BotGroupPeerLine =
  | { kind: 'asked'; from: string; to: string; question?: string }
  | { kind: 'told'; from: string; to: string }
  | { kind: 'read'; reader: string; peer: string }
  | { kind: 'items'; bot: string }
  | { kind: 'paused'; count: number }

/** Null for a row with no stored requester or replier (older ones too): the answer right below names
 *  the bot already, and may be its first. */
export function botGroupPeerLine(message: BotGroupMessage): BotGroupPeerLine | null {
  if (message.pausedAfter) {
    return { kind: 'paused', count: message.pausedAfter }
  }
  const name =
    (message.author.kind === 'bot' ? message.author.name : null) ?? message.turns[0]?.botName ?? ''
  if (message.requester) {
    const { name: from, told, question } = message.requester
    const to = message.turns[0]?.botName ?? name
    return told
      ? { kind: 'told', from, to }
      : { kind: 'asked', from, to, ...(question ? { question } : {}) }
  }
  if (message.fromItems) {
    return { kind: 'items', bot: name }
  }
  return message.answeredBy ? { kind: 'read', reader: name, peer: message.answeredBy.name } : null
}
