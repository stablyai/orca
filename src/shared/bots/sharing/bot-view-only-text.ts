// What free text (a name, a title, a purpose) may say to a view-only person: the one cleaning the page
// and the invitation both use.
import { redactBotText, scanBotText } from './bot-text-scan'

// `%40` is how a URL writes `@`. Starting only where a word does keeps a long word linear.
const EMAIL =
  /(?<![^\s@<>()[\]"',;:])[^\s@<>()[\]"',;:]+(?:@|%40)[^\s@<>()[\]"',;:]+\.[^\s@<>()[\]"',;:]+/g

/** Neither check covers the other: only the scan reads a URL's query, only the redactor a named password. */
function looksSecret(text: string): boolean {
  return scanBotText(text).some(({ kind }) => kind === 'secret') || redactBotText(text).leftOut > 0
}

/** Text people or the bot wrote, without any email address in it; only '…' when it looks like it holds a
 *  secret. Give it the whole text: a cut can leave part of an address or key that no pattern knows. */
export function viewOnlyText(text: string): string {
  // Read before emails go: removing one can break up a URL's sign-in part.
  return looksSecret(text) ? '…' : text.replace(EMAIL, '…').trim()
}
