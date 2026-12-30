import { readGitHubCalloutKind } from '../github/markdown/github-callouts'
import { interruptsParagraph } from './markdown-code-span-scanner'

const QUOTED = /^ {0,3}>/
const QUOTED_BLANK = /^ {0,3}>[ \t]*$/
const QUOTED_WORDS = /^ {0,3}>[^\p{L}\p{N}]*[\p{L}\p{N}]/u
const QUOTED_CONTENT = /^ {0,3}>(\t| ?)(.*)$/
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/

/** Whether source line `index` is the marker of an alert: alone on the first line of an unindented
 *  quote. In a list item or later in a quote, GitHub shows the marker as text. The next quoted line
 *  that is not blank must hold a word: under `---` or `|---|` the marker is a heading or a table
 *  header, and an alert with no words would leave nothing to show. */
export function isGitHubCalloutMarker(lines: readonly string[], index: number): boolean {
  const kind = /^>(?:\t| {1,4})\[!([a-z]+)\][ \t]*$/i.exec(lines[index])?.[1].toLowerCase()
  if (readGitHubCalloutKind(kind) === null || QUOTED.test(lines[index - 1] ?? '')) {
    return false
  }
  let next = index + 1
  while (QUOTED_BLANK.test(lines[next] ?? '')) {
    next += 1
  }
  return (
    QUOTED_WORDS.test(lines[next] ?? '') &&
    // A blank line ends the marker's paragraph, so no underline below it can reach the marker.
    (next > index + 1 || !isQuotedSetextHeading(lines, next))
  )
}

/** A `---` or `===` line that ends the paragraph makes all of it a heading, marker included. */
function isQuotedSetextHeading(lines: readonly string[], start: number): boolean {
  for (let index = start; index < lines.length; index += 1) {
    const quoted = QUOTED_CONTENT.exec(lines[index])
    // A tab after `>` leaves two columns of indentation.
    const content = quoted ? (quoted[1] === '\t' ? '  ' : '') + quoted[2] : ''
    if (SETEXT_UNDERLINE.test(content)) {
      return true
    }
    if (!content.trim() || interruptsParagraph(content.replace(/^ {1,3}(?! )/, ''))) {
      return false
    }
  }
  return false
}
