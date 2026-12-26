import { INDENTED_CODE } from '../../markdown/markdown-code-span-scanner'
import { getMarkdownFenceRanges } from '../../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../../markdown/markdown-indented-code-cursor'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../../native-chat/input/composer/agent-image-paste'

// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c|"[^"\n]*"/gu
// Code and quoted prose is data, never an address; blanked to keep every offset in place.
// Three or more backticks that open a line or list item, with no other backtick on that line, run to
// the next run at least as long; all others pair as plain ```. The cap keeps failed searches linear.
// `~~~` fences only from the start of a line or list item, up to a `~~~` later on that line or a
// line led by as many tildes.
const UNADDRESSED_PROSE =
  /(?=```)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<ticks>`{3,20})(?![^\n]*`)[\s\S]*?(?<!`)\k<ticks>(?:`+(?!\S))?|```[\s\S]*?(?:```|(?![\s\S]))|(?<!`)``(?!`)[^\n]*?(?<!`)``(?!`)|`[^`\n]*`|^[ \t]*>.*$|\u201c|"[^"\n]*"|(?=~~~)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<fence>~+)(?:[^\n]*?~~~|[\s\S]*?(?:^[ \t]*\k<fence>|(?![\s\S])))/gmu
// A file's `@path`, as drops and attachments write it, is data too. A quoted one is blanked first,
// so a stray quote before it never pairs with its opening quote.
const QUOTED_FILE_REFERENCES = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(`@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${unaddressed.source}`, 'gmu')
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)
const INDENTED_LINE = new RegExp(`${INDENTED_CODE.source}.*`, 'gm')
// Only a blank line ends a quote: indented text right under one continues it.
const LEADING_QUOTE = /^\s*(?:(?:>.*\r?\n[ \t]*)+\r?\n\s*)*/u
const blank = (span: string) => ' '.repeat(span.length)

/** Typed `text` with every `@` in its indented code blanked; the rest stays, as a fence or quote may
 *  end there. The first words, also those after a reply's quote, are never code: a send trims its
 *  text, and the preview sees the draft without the quote. Run it before image markers go: the
 *  spaces they leave are no indent. */
export function blankIndentedMentions(text: string): string {
  const words = text.replace(LEADING_QUOTE, '')
  const first = text.length - words.length
  let inCode: ReturnType<typeof createMarkdownIndentedCodeCursor> | undefined
  return text.replace(INDENTED_LINE, (line, offset: number) => {
    if (offset <= first) {
      return line
    }
    inCode ??= createMarkdownIndentedCodeCursor(words, getMarkdownFenceRanges(words))
    return inCode(offset - first) ? line.replaceAll('@', ' ') : line
  })
}

export function maskGroupMentionData(text: string, reply: boolean): string {
  return maskProse(
    text.replace(QUOTED_FILE_REFERENCES, blank),
    reply ? UNADDRESSED_REPLY : UNADDRESSED_TEXT
  )
}

function maskProse(source: string, pattern: RegExp): string {
  // Repeated unmatched opening quotes must not scan the rest of a draft on every match.
  const lastClose = source.lastIndexOf('\u201d')
  let visible = ''
  let from = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index
    if (match[0] === '\u201c') {
      if (start > lastClose) {
        continue
      }
      pattern.lastIndex = source.indexOf('\u201d', start + 1) + 1
    }
    visible += source.slice(from, start) + ' '.repeat(pattern.lastIndex - start)
    from = pattern.lastIndex
  }
  return visible + source.slice(from)
}

const PICKED_NAME = /@[^\s\p{Cc}][^\p{Cc}]{0,63}/u
const PICKED_TAB = new RegExp(`${PICKED_NAME.source}\t`, 'gu')
// Typing a word before @Name briefly joins it to the name. Keep its separator.
const STILL_NAMED = new RegExp(`${PICKED_NAME.source}$`, 'u')

// A picked name's tab takes one space on mobile. Leave tabs in code and quoted text alone.
export function botGroupMentionDisplayText(text: string): string {
  if (!text.includes('\t') || !text.includes('@')) {
    return text
  }
  const visible = maskGroupMentionData(blankIndentedMentions(text), false)
  let shown = ''
  let from = 0
  for (const match of visible.matchAll(PICKED_TAB)) {
    const tab = match.index + match[0].length - 1
    shown += `${text.slice(from, tab)} `
    from = tab + 1
  }
  return shown + text.slice(from)
}

// A tab separated from its name can indent the next address as code and broadcast the post.
export function removedGroupMentionSpace(
  before: string,
  after: string,
  caret: number
): { offset: number; size: number } | null {
  const ahead = after.slice(caret, caret + 66).indexOf('\t')
  if (ahead === -1) {
    return null
  }
  const at = caret + ahead
  const original = at + before.length - after.length
  if (
    before[original] !== '\t' ||
    STILL_NAMED.test(after.slice(Math.max(0, at - 66), at)) ||
    !before.endsWith(after.slice(at)) ||
    botGroupMentionDisplayText(before)[original] !== ' '
  ) {
    return null
  }
  // A fourth space would indent the line too. Keep one space after the caret.
  const size = /(?:^|\n) {3}$/u.test(after.slice(Math.max(0, at - 4), at)) ? 2 : 1
  return { offset: ahead + 1 - size, size }
}
