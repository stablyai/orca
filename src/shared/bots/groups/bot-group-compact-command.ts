import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'
import { agentSessionCompactCommandArgument } from '../../agent-session/conversation-context/agent-session-conversation-command'
import type { BotGroupMention } from './bot-group-mentions'

// What may stand between an address list and its command, full-width punctuation escaped.
const SEPARATORS = /[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*/uy
const INDENTED_CODE = /\n(?: {4}| {0,3}\t)[ \t]*\S/

/** The `/compact` a post is past the `@Name`s it opens with, or null for ordinary words. Only names
 *  before `at` address it; everything after steers the summary, as in any chat. */
export function botGroupCompactCommand(
  text: string,
  mentions: readonly BotGroupMention[]
): { at: number; command: NonNullable<AgentJournalMessageItem['command']> } | null {
  const skip = (from: number) => {
    SEPARATORS.lastIndex = from
    return from + (SEPARATORS.exec(text)?.[0].length ?? 0)
  }
  let at = skip(0)
  let addressed = false
  for (const { start, end, match } of mentions) {
    if (start === at && match !== 'none') {
      at = skip(end)
      addressed = true
    }
  }
  // Without a name, punctuation is the sentence's own, not a separator.
  if (!addressed && text.slice(0, at).trim()) {
    return null
  }
  const instructions = agentSessionCompactCommandArgument(text.slice(at))
  // Send trims the post. Only indentation after an address can put the command in code.
  if (instructions === null || INDENTED_CODE.test(text.slice(0, at + 1).trimStart())) {
    return null
  }
  return { at, command: { name: 'compact', ...(instructions ? { instructions } : {}) } }
}
