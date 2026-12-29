import { quietBotResultText } from '#shared/bot-quiet-result'

/** What a turn leaves on its post once its answer is a line of its own; clients read both as one. */
export const MOVED_GROUP_TURN = ':moved'

/** One bot's answer to a post, under its name; empty when it said nothing. */
export function botGroupPostAnswer(botName: string, reply: string | null | undefined): string {
  const words = quietBotResultText(reply ?? '')
  return words.trim() ? `${botName}:\n\n${words}` : ''
}
