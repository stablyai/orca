/** The command a message is: `!new` alone or `!compact`, with what to keep behind it if any; `/` where the app
 *  lets it through. On one line: a picture or file is listed on a line of its own. */
export function directCommandWord(text: string): 'new' | 'compact' | null {
  const word = /^[!/](?:(new)$|(compact)(?:[ \t].*)?$)/i.exec(text.trim())
  return word ? (word[1] ? 'new' : 'compact') : null
}

/** Not on GitHub or Linear, where nobody talks with a bot in a chat. */
export const isCompactCommand = (source: string, text: string): boolean =>
  source !== 'github' && source !== 'linear' && directCommandWord(text) === 'compact'
