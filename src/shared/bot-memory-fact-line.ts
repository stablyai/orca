import type { BotMemoryFact } from './bot-memory-lines'

/** The whole line of `text` that `fact` was read from. Forget is sent this, not the fact's words:
 *  words that open with a date of their own would read as a line with that date. */
export function botMemoryFactLine(text: string, fact: BotMemoryFact): string {
  return text.split(/\r?\n/)[fact.line]
}
