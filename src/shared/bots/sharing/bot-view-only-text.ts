// What free text (a name, a title, a purpose) may say to a view-only person: the one cleaning the page
// and the invitation both use.
import { redactBotText, scanBotText } from './bot-text-scan'

// `%40` is how a URL writes `@`.
const AT = /@|%40/
// A whole word, its `@`s included, and the bracketed address one may end in (`alice@[192.0.2.1]`). Read
// once each and only then searched: searching from every `@` is quadratic on a long run of them.
const WORD = /[^\s<>()[\]"',;:]+(?:(?<=@|%40)\[[\w:.-]+\])?/g
/** A domain, or an address in brackets. */
const isHost = (part: string): boolean => /.[.:]./.test(part)

function withoutEmails(text: string): string {
  let kept = ''
  let done = 0
  for (const { 0: word, index } of text.matchAll(WORD)) {
    const parts = word.split(AT)
    // `"first last"@example.com`: the name before the `@` is quoted, back to the nearest quote.
    const quote = parts[0] === '' && text[index - 1] === '"' ? text.lastIndexOf('"', index - 2) : -1
    const quoted = quote >= done && quote < index - 1
    const name = quoted ? 0 : parts.findIndex((part) => part !== '')
    if (parts.slice(name + 1).some(isHost)) {
      kept += `${text.slice(done, quoted ? quote : index)}…`
      done = index + word.length
    }
  }
  return kept + text.slice(done)
}

/** Neither check covers the other: only the scan reads a URL's query, only the redactor a named password. */
function looksSecret(text: string): boolean {
  return scanBotText(text).some(({ kind }) => kind === 'secret') || redactBotText(text).leftOut > 0
}

/** Text people or the bot wrote, without any email address in it; only '…' when it looks like it holds a
 *  secret. Give it the whole text: a cut can leave part of an address or key that no pattern knows. */
export function viewOnlyText(text: string): string {
  // Read before emails go: removing one can break up a URL's sign-in part.
  return looksSecret(text) ? '…' : withoutEmails(text).trim()
}
