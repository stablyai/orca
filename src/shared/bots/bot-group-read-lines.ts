import type { BotGroupMessage } from './bot-group-schema'

/** One line of a room as a bot reads it from outside: who said it, when, and what. */
export type BotGroupReadLine = {
  sequence: number
  at: number
  author: string
  text: string
  /** The automation whose run made this post. */
  run?: string
  images?: string[]
}

const LINE_MAX = 2_000

const cut = (text: string) => (text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)}…` : text)

/** A room's posts with each finished turn's reply after its post, the newest `limit` kept. */
export function botGroupReadLines(
  messages: readonly BotGroupMessage[],
  replies: ReadonlyMap<string, string>,
  limit: number
): BotGroupReadLine[] {
  const lines = messages.flatMap((message): BotGroupReadLine[] => [
    {
      sequence: message.sequence,
      at: message.createdAt,
      author: message.author.kind === 'owner' ? 'owner' : message.author.name,
      text: cut(message.text),
      ...(message.automationRun ? { run: message.automationRun.automation.name } : {}),
      ...(message.images?.length ? { images: message.images.map(({ name }) => name) } : {})
    },
    ...message.turns.flatMap((turn) => {
      const reply = replies.get(turn.operationId)
      return reply
        ? [
            {
              sequence: message.sequence,
              at: message.createdAt,
              author: turn.botName,
              text: cut(reply)
            }
          ]
        : []
    })
  ])
  return lines.slice(-limit)
}
