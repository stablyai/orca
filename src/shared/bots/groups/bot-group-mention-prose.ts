import { INDENTED_CODE } from '../../markdown/markdown-code-span-scanner'
import { readCachedMarkdownProse } from '../../markdown/blank-markdown'
import {
  getMarkdownFenceRanges,
  type MarkdownFenceRanges
} from '../../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../../markdown/markdown-indented-code-cursor'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../../native-chat/input/composer/agent-image-paste'
import { mentionStarts } from './bot-group-mention-starts'

// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c|"[^"\n]*"/gu
// Apostrophes inside words and a possessive 's after code or bold are not delimiters, and no quote
// closes after a space or opening bracket, or on a later line. A quote can touch CJK prose.
const WORD_LETTER = String.raw`\p{sc=Latin}\p{sc=Cyrillic}\p{sc=Greek}\p{sc=Hebrew}\p{sc=Armenian}`
const SINGLE_QUOTED = new RegExp(
  String.raw`(?<![${WORD_LETTER}\p{N}_])(?!(?<=[^\s([{])'s(?![${WORD_LETTER}]))'(?:[^'\r\n]|(?<=[${WORD_LETTER}])'(?=[${WORD_LETTER}]))*(?<![\s([{])'(?![${WORD_LETTER}\p{N}_])`,
  'u'
)
const CURLY_SINGLE_QUOTED = new RegExp(
  String.raw`\u2018(?:[^\u2018\u2019\r\n]|(?<=[${WORD_LETTER}])\u2019(?=[${WORD_LETTER}]))*(?:\u2019(?![${WORD_LETTER}])|(?<![${WORD_LETTER}])\u2019)`,
  'u'
)
// `«` after a word closes a reversed `»…«` pair; one-line pairs cannot swallow a code fence.
const PAIRED_QUOTED =
  /\u300c[^\u300c\u300d]*\u300d|\u300e[^\u300e\u300f]*\u300f|(?<![^\s([{])\u00ab[^\u00ab\u00bb\r\n]*\u00bb|\u201e[^\u201c-\u201e\r\n]*[\u201c\u201d]/u
// Code and quoted prose is data, never an address; blanked to keep every offset in place.
// Three or more backticks that open a line or list item, with no other backtick on that line, run to
// the next run at least as long; all others pair as plain ```. The cap keeps failed searches linear.
// `~~~` fences only from the start of a line or list item, up to a `~~~` later on that line or a
// line led by as many tildes.
const UNADDRESSED_PROSE =
  /(?=```)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<ticks>`{3,20})(?![^\n]*`)[\s\S]*?(?<!`)\k<ticks>(?:`+(?!\S))?|```[\s\S]*?(?:```|(?![\s\S]))|(?<!`)``(?!`)[^\n]*?(?<!`)``(?!`)|`[^`\n]*`|^[ \t]*>.*$|\u201c|"[^"\n]*"|(?=~~~)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<fence>~+)(?:[^\n]*?~~~|[\s\S]*?(?:^[ \t]*\k<fence>|(?![\s\S])))/gmu
const CLOSING_FENCE = /(?<=[\r\n]) {0,3}(`{3,}|~{3,}) *(?=[\r\n]{0,2}$)/
const NESTED_OPENER = /[\r\n] {0,3}`{3,}[^`\s][^`\r\n]*(?=[\r\n])/
// Backticks after code on their line that close nothing: more code follows, or the closing line does.
// The full-width `，。：；！？` is escaped: the orcad bundle must stay ASCII.
const TICKS_IN_CODE_LINE =
  /(?=`)(?<!`)(?<=\S[ \t]*)(`{3,})(?:[ \t]*(?:\r\n?|\n)$|(?![\s@,.:;!?\uFF0C\u3002\uFF1A\uFF1B\uFF01\uFF1F`]))/g
// A file's `@path`, as drops and attachments write it, is data too. A quoted one is blanked first,
// so a stray quote before it never pairs with its opening quote.
const QUOTED_FILE_REFERENCES = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')
// In pasted JSON, escaped quotes come in pairs inside one string; a lone one ends a Windows folder
// (`"C:\dir\"`), which the plain quote rule covers. Never restart at an unfinished string's escapes.
const ESCAPED_STRING =
  /(?<!\\)"(?:(?:[^"\\\n]|\\[^"\n])*\\"(?:[^"\\\n]|\\[^"\n])*\\")*(?:[^"\\\n]|\\[^"\n])*"/u
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(
    `@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${ESCAPED_STRING.source}|(?<example>${SINGLE_QUOTED.source}|${CURLY_SINGLE_QUOTED.source}|${PAIRED_QUOTED.source})|${unaddressed.source}`,
    'gmu'
  )
const LIST_ITEM_QUOTE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+>.*$/gm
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
  const source = text.replace(QUOTED_FILE_REFERENCES, blank)
  // Only hide addresses on the explicit quote line. A quote mark here can still open
  // a multiline quotation whose other lines must stay out of the audience too.
  const prose =
    !reply && source.includes('>')
      ? source.replace(LIST_ITEM_QUOTE, (line) => line.replaceAll('@', ' '))
      : source
  return maskProse(prose, reply ? UNADDRESSED_REPLY : UNADDRESSED_TEXT)
}

function maskProse(source: string, pattern: RegExp): string {
  // Repeated unmatched opening quotes must not scan the rest of a draft on every match.
  const lastClose = source.lastIndexOf('\u201d')
  let visible = ''
  let from = 0
  let fences: MarkdownFenceRanges | undefined
  let nextFence = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index
    if (match[0] === '\u201c') {
      if (start > lastClose) {
        continue
      }
      pattern.lastIndex = source.indexOf('\u201d', start + 1) + 1
    }
    if (match.groups?.ticks) {
      fences ??= wholeFences(source)
      while (nextFence < fences.length && fences[nextFence][1] <= start) {
        nextFence += 1
      }
      const fence = fences[nextFence]
      // A fence line is indented by three spaces at most, so a wider gap means another opener.
      if (fence && start >= fence[0] && start - fence[0] <= 3) {
        pattern.lastIndex = fence[1]
        while (/[\r\n]/.test(source.charAt(pattern.lastIndex - 1))) {
          pattern.lastIndex -= 1
        }
      }
    }
    // Keep the punctuation next to a real name and the offsets of later handoffs.
    const example = match.groups?.example
    visible +=
      source.slice(from, start) +
      (example ? example.replaceAll('@', ' ') : ' '.repeat(pattern.lastIndex - start))
    from = pattern.lastIndex
  }
  return visible + source.slice(from)
}

/** The Markdown fences of a message, or none unless backticks inside a line of code show that ending a
 *  block at the next run is wrong. Mixing both rules shifts the pairs, and people do close blocks at
 *  the end of a code line, so one unclosed fence, nested opener or stray run rules out all of them. */
function wholeFences(source: string): MarkdownFenceRanges {
  const fences = getMarkdownFenceRanges(source)
  let from = 0
  let ticksInCode = false
  for (const [start, end] of fences) {
    const block = source.slice(start, end)
    const opener = block.trimStart().match(/^(?:`+|~+)/)?.[0] ?? ''
    const close = CLOSING_FENCE.exec(block)
    if (!close?.[1].startsWith(opener) || source.slice(from, start).includes('```')) {
      return []
    }
    if (opener.startsWith('`')) {
      if (NESTED_OPENER.test(block)) {
        return []
      }
      ticksInCode ||= [...block.slice(0, close.index).matchAll(TICKS_IN_CODE_LINE)].some(
        ([, ticks]) => ticks.length >= opener.length
      )
    }
    from = end
  }
  return ticksInCode && !source.slice(from).includes('```') ? fences : []
}

// Native tab stops can leave no gap after a name. Keep the original tab for copying and delivery.
export function botGroupMentionDisplayText(text: string): string {
  if (!text.includes('\t') || !text.includes('@')) {
    return text
  }
  const visible = maskGroupMentionData(blankIndentedMentions(text), false)
  let shown = ''
  let from = 0
  for (const { start, inLink } of mentionStarts(visible)) {
    if (inLink || start < from) {
      continue
    }
    const tab = visible.slice(start, start + 66).search(/[\p{Cc}]/u)
    if (tab > 1 && visible[start + tab] === '\t') {
      shown += `${text.slice(from, start + tab)} `
      from = start + tab + 1
    }
  }
  return shown + text.slice(from)
}

const BLOCKQUOTE_INTERRUPTER =
  /^[ \t]*$|^[ ]{0,3}(?:`{3,}|~{3,}|#{1,6}(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$|(?:[-*+]|\d{1,9}[.)])[ \t])/
const LINK_DEFINITION_LINE = /^[ ]{0,3}\[[^\]\n]+\]:[^\n]*$/gm
const IMAGE_OR_LINK = /(!)?\[([^\]\n]*)\](?:\(([^)\n]*)\)|\[([^\]\n]*)\])/g

function blankPreservingNewlines(text: string): string {
  return text
    .split('\n')
    .map((line) => ' '.repeat(line.length))
    .join('\n')
}

function blankBlockquotes(source: string): string {
  const lines = source.split('\n')
  let inBlockquote = false
  return lines
    .map((line) => {
      if (/^[ ]{0,3}>/.test(line)) {
        inBlockquote = true
        return ' '.repeat(line.length)
      }
      if (inBlockquote) {
        if (BLOCKQUOTE_INTERRUPTER.test(line)) {
          inBlockquote = false
          return line
        }
        return ' '.repeat(line.length)
      }
      return line
    })
    .join('\n')
}

function blankInlineCodeSpans(source: string): string {
  let out = ''
  let cursor = 0
  while (cursor < source.length) {
    const tickStart = source.indexOf('`', cursor)
    if (tickStart === -1) {
      out += source.slice(cursor)
      break
    }
    let tickEnd = tickStart
    while (tickEnd < source.length && source[tickEnd] === '`') {
      tickEnd += 1
    }
    const ticks = source.slice(tickStart, tickEnd)
    let search = tickEnd
    let closeEnd = -1
    while (search < source.length) {
      const next = source.indexOf('`', search)
      if (next === -1) {
        break
      }
      let nextEnd = next
      while (nextEnd < source.length && source[nextEnd] === '`') {
        nextEnd += 1
      }
      if (nextEnd - next === ticks.length) {
        const span = source.slice(tickEnd, next)
        if (!/\r?\n[ \t]*\r?\n/.test(span)) {
          closeEnd = nextEnd
        }
        break
      }
      search = nextEnd
    }
    if (closeEnd !== -1) {
      out +=
        source.slice(cursor, tickStart) + blankPreservingNewlines(source.slice(tickStart, closeEnd))
      cursor = closeEnd
    } else {
      out += source.slice(cursor, tickEnd)
      cursor = tickEnd
    }
  }
  return out
}

function collectFallbackLinkData(prose: string): (readonly [number, number])[] {
  const ranges: [number, number][] = []
  for (const match of prose.matchAll(LINK_DEFINITION_LINE)) {
    ranges.push([match.index, match.index + match[0].length])
  }
  for (const match of prose.matchAll(IMAGE_OR_LINK)) {
    const start = match.index
    const end = start + match[0].length
    if (match[1] === '!') {
      ranges.push([start, end])
    } else {
      const labelEnd = start + 1 + match[2].length
      ranges.push([labelEnd, end])
    }
  }
  return ranges.toSorted((left, right) => left[0] - right[0])
}

/** Synchronous prose + link-data projection matching `readMarkdownProse` for pending handoff checks. */
export function readReplyMentionProseSync(reply: string): {
  prose: string
  linkData: (readonly [number, number])[]
} {
  const cached = readCachedMarkdownProse(reply)
  if (cached) {
    return cached
  }
  const fences = getMarkdownFenceRanges(reply)
  let withoutFences = ''
  let cursor = 0
  for (const [start, end] of fences) {
    withoutFences += reply.slice(cursor, start) + blankPreservingNewlines(reply.slice(start, end))
    cursor = end
  }
  withoutFences += reply.slice(cursor)
  const prose = blankInlineCodeSpans(blankBlockquotes(blankIndentedMentions(withoutFences)))
  return { prose, linkData: collectFallbackLinkData(prose) }
}
