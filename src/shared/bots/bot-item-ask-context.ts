import { botItemAskText, type BotItemDecision } from './bot-item-ask'

/** The context an ask's plain text opens with, from the text and decisions a list read carries; null
 *  when the text wasn't written by `botItemAskText`. */
export function botItemAskContext(
  text: string,
  decisions: readonly BotItemDecision[]
): string | null {
  const tail = botItemAskText({
    questions: decisions.map(({ question, replies }) => {
      const recommended = replies.findIndex((reply) => reply.recommended)
      return {
        prompt: question,
        options: replies,
        ...(recommended === -1 ? {} : { recommended })
      }
    })
  })
  if (text === tail) {
    return ''
  }
  return text.endsWith(`\n\n${tail}`) ? text.slice(0, -tail.length - 2) : null
}
