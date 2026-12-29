import { quietBotResultText } from '#shared/bot-quiet-result'

type AnsweringLine = {
  turns: readonly { botName: string; reply?: string | null }[]
  remoteAsks?: readonly { name: string; reply?: { kind: string; text?: string } }[]
}

/** The last answer on one line of a room, under its bot's name; empty when nobody said anything. */
export function botGroupLineAnswer({ turns, remoteAsks = [] }: AnsweringLine): string {
  const answers = [
    ...turns.map(({ botName, reply }) => ({ name: botName, reply })),
    ...remoteAsks.map(({ name, reply }) => ({ name, reply: reply?.text }))
  ].map(({ name, reply }) => ({ name, words: quietBotResultText(reply ?? '') }))
  const last = answers.findLast(({ words }) => words.trim())
  return last ? `${last.name}:\n\n${last.words}` : ''
}
