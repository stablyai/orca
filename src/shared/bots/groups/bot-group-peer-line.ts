import type { BotGroupMessage } from './bot-group-schema'

/** What a bot's room line says: who asked or told whom, or whose reply the asker read. */
export type BotGroupPeerLine =
  | { kind: 'asked' | 'told'; from: string; to: string }
  | { kind: 'read'; reader: string; peer: string }
  | { kind: 'items'; bot: string }
  | { kind: 'paused'; count: number }
  | { kind: 'external'; name: string; text: string }

/** Null for a row with no stored requester or replier (older ones too): the answer right below names
 *  the bot already, and may be its first. */
export function botGroupPeerLine(message: BotGroupMessage): BotGroupPeerLine | null {
  if (message.pausedAfter) {
    return { kind: 'paused', count: message.pausedAfter }
  }
  if (message.external) {
    return { kind: 'external', name: message.external.name, text: message.text }
  }
  const name =
    (message.author.kind === 'bot' ? message.author.name : null) ?? message.turns[0]?.botName ?? ''
  if (message.requester) {
    const kind = message.requester.told ? 'told' : 'asked'
    const to = message.turns[0]?.botName ?? message.remoteAsks?.[0]?.name ?? name
    return { kind, from: message.requester.name, to }
  }
  if (message.fromItems) {
    return { kind: 'items', bot: name }
  }
  return message.answeredBy ? { kind: 'read', reader: name, peer: message.answeredBy.name } : null
}
