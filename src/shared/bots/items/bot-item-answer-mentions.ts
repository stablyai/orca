// Chats and terminals mentioned in an item's answers. An answer holds them in the sent form: its words,
// a blank line, then one routing note each for the agent. One comment has one such block, last, so
// answers sent together give their notes to it and readers take it off before reading the lines.
import { splitAgentReferenceNotes } from '../../orchestration/mailbox/orchestration-agent-reference'
import { botMentionLabel, splitBotMentions } from '../turns/bot-mention-context'

/** Sent words, and the routing notes that follow them. */
export function botItemWordsAndNotes(sent: string): { words: string; notes: string[] } {
  const words = splitAgentReferenceNotes(sent)?.body
  return words === undefined
    ? { words: sent, notes: [] }
    : { words, notes: sent.slice(words.length).trim().split('\n') }
}

export function botItemWithNotes(words: string, notes: readonly string[]): string {
  return notes.length > 0 ? `${words}\n\n${[...new Set(notes)].join('\n')}` : words
}

/** Answers' words, and the one block of notes a comment of them ends with. */
export function botItemGatheredNotes(answers: readonly (string | null)[]): {
  words: (string | null)[]
  notes: string[]
} {
  const byLabel = new Map<string, string>()
  const words = answers.map((answer) => {
    if (!answer) {
      return answer
    }
    const own = botItemWordsAndNotes(answer)
    const labels = splitAgentReferenceNotes(answer)?.mentions.map(({ label }) => label) ?? []
    // shortcut: two answers naming different chats the same keep the later one's note on its line, where it shows as text; number the names when that happens in use.
    if (labels.some((label, at) => (byLabel.get(label) ?? own.notes[at]) !== own.notes[at])) {
      return answer
    }
    labels.forEach((label, at) => byLabel.set(label, own.notes[at]!))
    return own.words
  })
  return { words, notes: [...byLabel.values()] }
}

/** Sent words as plain text on one line of the card: a mention reads `@name`, its note is left out. */
export function botItemPlainWords(sent: string): string {
  const split = splitAgentReferenceNotes(sent)
  // The body frames a mention's name as its note does.
  const words = (split?.mentions ?? []).reduce(
    (text, { label }) => text.replaceAll(`@${label.replace(/[\\"[\]]/g, '\\$&')}`, `@${label}`),
    split?.body ?? sent
  )
  return splitBotMentions(words)
    .map((part) => (typeof part === 'string' ? part : botMentionLabel(part)))
    .join('')
}
