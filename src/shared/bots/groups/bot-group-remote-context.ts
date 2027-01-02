import { quietBotResultText } from '../../bot-quiet-result'
import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { remoteMemberKey } from './bot-group-mentions'
import type { BotGroupMessage } from './bot-group-schema'

// What a group member's room context takes from its remote members' questions and answers.

/** This post's question reached that remote member's computer, so it has seen the room to here. */
export function remoteMemberAsked(message: BotGroupMessage, remoteKey: string | null): boolean {
  return (message.remoteAsks ?? []).some(
    (ask) => remoteMemberKey(ask) === remoteKey && ask.state === 'sent'
  )
}

/** Other remote members' answers to this post, named with their computer, as context lines. */
export function remoteAnswerLines(message: BotGroupMessage, remoteKey: string | null) {
  return (message.remoteAsks ?? []).flatMap((ask) => {
    const id = remoteMemberKey(ask)
    if (id === remoteKey || ask.reply?.kind !== 'answer') {
      return []
    }
    const text = quietBotResultText(ask.reply.text)
    if (!text) {
      return []
    }
    const name = `${ask.name} (${ask.computer})`
    return [
      {
        requestId: ask.requestId,
        author: { kind: 'bot' as const, id, name },
        text: sliceTailAtCodeUnitLimit(text, 16_000)
      }
    ]
  })
}
