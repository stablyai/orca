import type { AgentJournalMessageItem } from '../agent-session/journal/agent-session-journal-types'
import { agentSessionCompactCommandArgument } from '../agent-session/conversation-context/agent-session-conversation-command'
import type { BotGroupMention } from './bot-group-mentions'

// What may stand between an address list and its command, full-width punctuation escaped.
const LEADING_SEPARATORS = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]+/u
const INDENTED_CODE = /\n(?: {4}| {0,3}\t)[ \t]*$/

/** The `/compact` a post is past the `@Name`s it opens with, or null for ordinary words. Only names
 *  before `at` address it; everything after steers the summary, as in any chat. */
export function botGroupCompactCommand(
  text: string,
  mentions: readonly BotGroupMention[]
): { at: number; command: NonNullable<AgentJournalMessageItem['command']> } | null {
  const named = mentions.findLast(({ leading, match }) => leading && match !== 'none')?.end ?? 0
  const at = named + (LEADING_SEPARATORS.exec(text.slice(named))?.[0].length ?? 0)
  const instructions = agentSessionCompactCommandArgument(text.slice(at))
  if (instructions === null || INDENTED_CODE.test(text.slice(0, at))) {
    return null
  }
  return { at, command: { name: 'compact', ...(instructions ? { instructions } : {}) } }
}
