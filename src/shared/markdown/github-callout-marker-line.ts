import { readGitHubCalloutKind } from '../github/markdown/github-callouts'
import { interruptsParagraph } from './markdown-code-span-scanner'

const QUOTED_WORDS = /^ {0,3}>[^\p{L}\p{N}]*[\p{L}\p{N}]/u
const QUOTED_CONTENT = /^ {0,3}>(\t| ?)(.*)$/
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/

/** Whether source line `index` is the marker of an alert: alone on the first line of an unindented
 *  quote that a blank line precedes. In a list item or later in a quote, GitHub shows the marker as
 *  text. The next line must hold a word: under `---` or `|---|` the marker is a heading or a table
 *  header, and an alert with no words would leave nothing to show. */
export function isGitHubCalloutMarker(lines: readonly string[], index: number): boolean {
  const kind = /^>(?:\t| {1,4})\[!([a-z]+)\][ \t]*$/i.exec(lines[index])?.[1].toLowerCase()
  return (
    readGitHubCalloutKind(kind) !== null &&
    /^[ \t]*$/.test(lines[index - 1] ?? '') &&
    QUOTED_WORDS.test(lines[index + 1] ?? '') &&
    !isQuotedSetextHeading(lines, index + 1)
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
    if (!content.trim() || interruptsParagraph(content)) {
      return false
    }
  }
  return false
}
