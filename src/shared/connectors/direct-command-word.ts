/** The command a message is: `!new` alone or `!compact`, with what to keep behind it if any; `/` where the app
 *  lets it through. */
export function directCommandWord(text: string): 'new' | 'compact' | null {
  const word = /^[!/](?:(new)$|(compact)(?:\s|$))/i.exec(text.trim())
  return word ? (word[1] ? 'new' : 'compact') : null
}
