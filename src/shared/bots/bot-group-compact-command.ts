import type { AgentJournalMessageItem } from '../agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionCompactArgument } from '../agent-session/view/structured-agent-session-composer'
import type { Bot } from '../bot-types'
import { roomMentions } from './bot-group-mentions'

// What may stand between an address list and its command, full-width punctuation escaped.
const LEADING_SEPARATORS = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]+/u
const INDENTED_CODE = /\n(?: {4}| {0,3}\t)[ \t]*$/

/** The `/compact` a post is once its leading `@Name`s are read, or null for ordinary words. Text after
 *  it steers the summary, as in any chat; `@Name`s alone there only address it. */
export function botGroupCompactCommand(
  text: string,
  group: Parameters<typeof roomMentions>[1],
  bots: readonly Pick<Bot, 'id' | 'name'>[]
): NonNullable<AgentJournalMessageItem['command']> | null {
  const words = roomMentions(text, group, bots).reduce(
    (rest, { start, end, match }) =>
      match === 'none' ? rest : rest.slice(0, start) + ' '.repeat(end - start) + rest.slice(end),
    text
  )
  const from = LEADING_SEPARATORS.exec(words)?.[0].length ?? 0
  const argument = structuredAgentSessionCompactArgument(words.slice(from))
  if (argument === null || INDENTED_CODE.test(text.slice(0, from))) {
    return null
  }
  const instructions = argument && structuredAgentSessionCompactArgument(text.slice(from))
  return { name: 'compact', ...(instructions ? { instructions } : {}) }
}
