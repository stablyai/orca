import {
  findHtmlCommentEnd,
  indexCodeSpans,
  isEscapedAt
} from '../../markdown/markdown-plain-delimiters'
import { INDENTED_CODE } from '../../markdown/markdown-code-span-scanner'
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
// HTML comments and `<code>`/`<pre>` elements are hidden or code, never addresses.
const HTML_DATA = /<!--|<(?<htmlTag>[cC][oO][dD][eE]|[pP][rR][eE])(?=[\s/>]|$)/u
const HTML_TAG_TOKEN = /<!--|<(\/?)(code|pre)(?=[\s/>]|$)/giu
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(
    `@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${ESCAPED_STRING.source}|(?<example>${SINGLE_QUOTED.source}|${CURLY_SINGLE_QUOTED.source}|${PAIRED_QUOTED.source})|${HTML_DATA.source}|${unaddressed.source}`,
    'gmu'
  )
const LIST_ITEM_QUOTE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+>.*$/gm
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)
const INDENTED_LINE = new RegExp(`${INDENTED_CODE.source}.*`, 'gm')
// Only a blank line ends a quote: indented text right under one continues it.
const LEADING_QUOTE = /^\s*(?:(?:>.*\r?\n[ \t]*)+\r?\n\s*)*/u
const blank = (span: string) => ' '.repeat(span.length)

function blankIndented(text: string, pattern: RegExp): string {
  const words = text.replace(LEADING_QUOTE, '')
  const first = text.length - words.length
  let inCode: ReturnType<typeof createMarkdownIndentedCodeCursor> | undefined
  return text.replace(INDENTED_LINE, (line, offset: number) => {
    if (offset <= first) {
      return line
    }
    inCode ??= createMarkdownIndentedCodeCursor(words, getMarkdownFenceRanges(words))
    return inCode(offset - first) ? line.replace(pattern, ' ') : line
  })
}

/** Typed `text` with every `@` in its indented code blanked; the rest stays, as a fence or quote may
 *  end there. The first words, also those after a reply's quote, are never code: a send trims its
 *  text, and the preview sees the draft without the quote. Run it before image markers go: the
 *  spaces they leave are no indent. */
export function blankIndentedMentions(text: string): string {
  return blankIndented(text, /@/g)
}

export function maskGroupMentionData(text: string, reply: boolean): string {
  const source = text.replace(QUOTED_FILE_REFERENCES, blank)
  // Only hide addresses and HTML openers on list-quote and indented-code lines so multiline
  // quote delimiters still pair while openers there cannot swallow a later paragraph.
  let prose =
    !reply && source.includes('>')
      ? source.replace(LIST_ITEM_QUOTE, (line) => line.replace(/[@<]/g, ' '))
      : source
  if (!reply && prose.includes('<')) {
    prose = blankIndented(prose, /</g)
  }
  return maskProse(prose, reply ? UNADDRESSED_REPLY : UNADDRESSED_TEXT, reply)
}

function blankRanges(source: string, ranges: Iterable<readonly [number, number]>): string {
  const parts: string[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (start >= cursor) {
      parts.push(source.slice(cursor, start), ' '.repeat(end - start))
      cursor = end
    }
  }
  return parts.length > 0 ? parts.join('') + source.slice(cursor) : source
}

/** Quote-aware scan for the `>` ending an HTML opening tag; returns null if malformed/unclosed. */
function scanHtmlOpenTagEnd(
  source: string,
  afterName: number,
  lastGt: number
): { end: number; selfClosing: boolean } | null {
  if (afterName > lastGt) {
    return null
  }
  for (let i = afterName; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '"' || ch === "'") {
      const close = source.indexOf(ch, i + 1)
      if (close === -1) {
        return null
      }
      i = close
    } else if (ch === '<') {
      return null
    } else if (ch === '>') {
      return { end: i + 1, selfClosing: source[i - 1] === '/' }
    }
  }
  return null
}

/** Single linear pass matching nested `<code>`/`<pre>` openers to closers, skipping Markdown code,
 *  blockquotes and HTML comments so examples or unclosed outer tags never hide later mentions. */
function indexHtmlTagClosers(source: string, from: number, reply: boolean): Map<number, number> {
  let masked = blankRanges(source, getMarkdownFenceRanges(source))
  if (!reply && masked.includes('>')) {
    masked = masked.replace(/^[ \t]*>.*$/gm, blank)
  }
  if (masked.includes('`')) {
    masked = blankRanges(masked, indexCodeSpans(masked))
  }
  const closers = new Map<number, number>()
  const codeStack: number[] = []
  const preStack: number[] = []
  const lastGt = masked.lastIndexOf('>')
  const lastCommentClose = masked.includes('<!--') ? masked.lastIndexOf('-->') : -1
  HTML_TAG_TOKEN.lastIndex = from
  for (let match = HTML_TAG_TOKEN.exec(masked); match; match = HTML_TAG_TOKEN.exec(masked)) {
    const start = match.index
    if (isEscapedAt(masked, start)) {
      continue
    }
    if (match[0] === '<!--') {
      const commentEnd = findHtmlCommentEnd(masked, start, lastCommentClose)
      if (commentEnd !== -1) {
        HTML_TAG_TOKEN.lastIndex = commentEnd
      }
      continue
    }
    const isCode = match[2].toLowerCase() === 'code'
    if (match[1] === '/') {
      let end = HTML_TAG_TOKEN.lastIndex
      while (end < masked.length && /\s/.test(masked[end])) {
        end += 1
      }
      if (masked[end] !== '>') {
        continue
      }
      HTML_TAG_TOKEN.lastIndex = end + 1
      const stack = isCode ? codeStack : preStack
      const openStart = stack.pop()
      if (openStart !== undefined) {
        closers.set(openStart, end + 1)
        const other = isCode ? preStack : codeStack
        while ((other.at(-1) ?? -1) > openStart) {
          other.pop()
        }
      }
      continue
    }
    const tag = scanHtmlOpenTagEnd(masked, HTML_TAG_TOKEN.lastIndex, lastGt)
    if (!tag) {
      continue
    }
    HTML_TAG_TOKEN.lastIndex = tag.end
    if (!tag.selfClosing) {
      ;(isCode ? codeStack : preStack).push(start)
    }
  }
  return closers
}

function maskProse(source: string, pattern: RegExp, reply: boolean): string {
  // Repeated unmatched opening quotes must not scan the rest of a draft on every match.
  const lastClose = source.lastIndexOf('\u201d')
  let lastCommentClose: number | undefined
  let htmlClosers: Map<number, number> | undefined
  let visible = ''
  let from = 0
  let fences: MarkdownFenceRanges | undefined
  let nextFence = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index
    const isHtml = match[0] === '<!--' || Boolean(match.groups?.htmlTag)
    if (match[0] === '<!--') {
      if (isEscapedAt(source, start)) {
        continue
      }
      lastCommentClose ??= source.lastIndexOf('-->')
      const commentEnd = findHtmlCommentEnd(source, start, lastCommentClose)
      if (commentEnd === -1) {
        continue
      }
      pattern.lastIndex = commentEnd
    } else if (match.groups?.htmlTag) {
      htmlClosers ??= indexHtmlTagClosers(source, start, reply)
      const htmlEnd = htmlClosers.get(start)
      if (htmlEnd === undefined) {
        continue
      }
      pattern.lastIndex = htmlEnd
    } else if (match[0] === '\u201c') {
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
      (example
        ? example.replaceAll('@', ' ')
        : isHtml
          ? source.slice(start, pattern.lastIndex).replace(/[^\r\n]/g, ' ')
          : ' '.repeat(pattern.lastIndex - start))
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
