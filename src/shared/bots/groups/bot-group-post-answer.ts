import { quietBotResultText } from '#shared/bot-quiet-result'

/** One bot's answer to a post, under its name; empty when it said nothing. */
export function botGroupPostAnswer(botName: string, reply: string | null | undefined): string {
  const words = quietBotResultText(reply ?? '')
  return words.trim() ? `${botName}:\n\n${words}` : ''
}
