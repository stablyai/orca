import { findHtmlCommentEnd, isEscapedAt } from '../../markdown/markdown-plain-delimiters'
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
const HTML_DATA = /<!--|<(?<htmlTag>[cC][oO][dD][eE]|[pP][rR][eE])(?:\s[^<>]*)?>/u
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

type HtmlMaskState = { lastCommentClose?: number; codeExhausted: boolean; preExhausted: boolean }

function findHtmlDataEnd(
  source: string,
  match: RegExpExecArray,
  afterOpen: number,
  state: HtmlMaskState
): number {
  const start = match.index
  if (isEscapedAt(source, start)) {
    return -1
  }
  if (match[0] === '<!--') {
    state.lastCommentClose ??= source.lastIndexOf('-->')
    return findHtmlCommentEnd(source, start, state.lastCommentClose)
  }
  if (match[0].endsWith('/>')) {
    return -1
  }
  const isCode = match.groups?.htmlTag?.toLowerCase() === 'code'
  if (isCode ? state.codeExhausted : state.preExhausted) {
    return -1
  }
  const closeTag = isCode ? /<\/code\s*>/gi : /<\/pre\s*>/gi
  closeTag.lastIndex = afterOpen
  if (!closeTag.test(source)) {
    if (isCode) {
      state.codeExhausted = true
    } else {
      state.preExhausted = true
    }
    return -1
  }
  return closeTag.lastIndex
}

function maskProse(source: string, pattern: RegExp): string {
  // Repeated unmatched opening quotes must not scan the rest of a draft on every match.
  const lastClose = source.lastIndexOf('\u201d')
  const htmlState: HtmlMaskState = { codeExhausted: false, preExhausted: false }
  let visible = ''
  let from = 0
  let fences: MarkdownFenceRanges | undefined
  let nextFence = 0
  pattern.lastIndex = 0
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    const start = match.index
    const isHtml = match[0] === '<!--' || Boolean(match.groups?.htmlTag)
    if (isHtml) {
      const htmlEnd = findHtmlDataEnd(source, match, pattern.lastIndex, htmlState)
      if (htmlEnd === -1) {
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
