import { type BotMemoryFact, parseBotMemoryFacts } from './bot-memory-lines'

/** One line's date and fact text; a line that states no fact is its whole text, undated. */
export function botMemoryLineFact(line: string): Pick<BotMemoryFact, 'date' | 'text'> {
  return parseBotMemoryFacts(line)[0] ?? { date: null, text: line.trim() }
}
