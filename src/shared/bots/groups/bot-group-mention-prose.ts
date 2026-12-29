import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../../native-chat/input/composer/agent-image-paste'
import { nativeChatReplyQuoteOf } from '../../native-chat/input/quotes/native-chat-reply-quote'
import { mentionStarts } from './bot-group-mention-starts'

/** A CommonMark code block range in UTF-16 offsets, with whether it is fenced (vs indented). */
export type CodeBlockRange = readonly [start: number, end: number, fenced: boolean]

/** Finds CommonMark code blocks (fenced and indented) in UTF-16 offsets synchronously. */
export type FindCodeBlocks = (text: string) => readonly CodeBlockRange[]

/** No-op finder for text whose code blocks were already blanked via `blankMentionCodeBlocks`. */
export const NO_CODE_BLOCKS: FindCodeBlocks = () => []

// Only text with a backtick/tilde fence candidate or a 4-space/tab indent can contain a code block.
const CODE_BLOCK_CANDIDATE = /`{3}|~{3}|\t| {4}/
// Single-line `~~~ ... ~~~` is decorative prose (not a multiline tilde fence), so shield its opener
// from CommonMark before finding code blocks while keeping indentation and offsets identical.
const INLINE_TILDE_OPEN =
  /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]+)*)(~{3,})(?=[^\r\n~][^\r\n]*?~{3,})/gmu
// Two slots cover a single keystroke's composer reads (draft + quoted-reply or before + after); cap
// at 128 KB (above the 100 KB message limit) to bound retained references.
const MAX_CACHE_LENGTH = 131_072

type CodeBlockCache = {
  lastSource: string
  lastRanges: readonly CodeBlockRange[]
  prevSource: string
  prevRanges: readonly CodeBlockRange[]
}

const codeBlockCaches = new WeakMap<FindCodeBlocks, CodeBlockCache>()

// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c|"[^"\r\n]*"/gu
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
// Inline code, line-by-line `>` quotes, single-line `~~~ ... ~~~` spans, and quoted strings stay
// data; fenced and indented code blocks come blanked from the Markdown parser.
const UNADDRESSED_PROSE =
  /(?=```)(?<!`)(?<!(?<!\\)(?:\\\\)*\\)(?<ticks>`{3,20})(?!`)(?:[^\r\n]|(?:\r\n|\r|\n)(?![ \t]*(?:\r\n|\r|\n)))*?(?<!`)\k<ticks>(?!`)|(?<!`)``(?!`)[^\r\n]*?(?<!`)``(?!`)|`[^`\r\n]*`|^[ \t]*>.*$|\u201c|"[^"\r\n]*"|(?=~~~)(?<=^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]+)*)~{3,}(?=[^\r\n~])[^\r\n]*?~{3,}/gmu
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
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)
const blank = (span: string) => ' '.repeat(span.length)

function cachedCodeBlocks(
  source: string,
  findCodeBlocks: FindCodeBlocks
): readonly CodeBlockRange[] {
  if (findCodeBlocks === NO_CODE_BLOCKS || !CODE_BLOCK_CANDIDATE.test(source)) {
    return []
  }
  let cache = codeBlockCaches.get(findCodeBlocks)
  if (cache) {
    if (source === cache.lastSource) {
      return cache.lastRanges
    }
    if (source === cache.prevSource) {
      const ranges = cache.prevRanges
      cache.prevSource = cache.lastSource
      cache.prevRanges = cache.lastRanges
      cache.lastSource = source
      cache.lastRanges = ranges
      return ranges
    }
  }
  const ranges = findCodeBlocks(source)
  if (source.length <= MAX_CACHE_LENGTH) {
    if (!cache) {
      cache = { lastSource: source, lastRanges: ranges, prevSource: '', prevRanges: [] }
      codeBlockCaches.set(findCodeBlocks, cache)
    } else {
      cache.prevSource = cache.lastSource
      cache.prevRanges = cache.lastRanges
      cache.lastSource = source
      cache.lastRanges = ranges
    }
  }
  return ranges
}

function applyBlankRanges(
  source: string,
  ranges: readonly CodeBlockRange[],
  indentedOnly: boolean
): string {
  if (ranges.length === 0) {
    return source
  }
  const parts: string[] = []
  let cursor = 0
  for (const [start, end, fenced] of ranges) {
    if (indentedOnly && fenced) {
      continue
    }
    const from = Math.max(start, cursor)
    if (end <= from) {
      continue
    }
    parts.push(source.slice(cursor, from), source.slice(from, end).replace(/[^\r\n]/g, ' '))
    cursor = end
  }
  if (parts.length === 0) {
    return source
  }
  parts.push(source.slice(cursor))
  return parts.join('')
}

function blankBodyCodeBlocks(
  body: string,
  findCodeBlocks: FindCodeBlocks,
  indentedOnly: boolean
): string {
  if (!body.includes('~~~')) {
    return applyBlankRanges(body, cachedCodeBlocks(body, findCodeBlocks), indentedOnly)
  }
  const shieldedRanges: [number, number][] = []
  const shielded = body.replace(
    INLINE_TILDE_OPEN,
    (_match, prefix: string, fence: string, offset: number) => {
      const start = offset + prefix.length
      shieldedRanges.push([start, start + fence.length])
      return prefix + 'x'.repeat(fence.length)
    }
  )
  const masked = applyBlankRanges(
    shielded,
    cachedCodeBlocks(shielded, findCodeBlocks),
    indentedOnly
  )
  if (shieldedRanges.length === 0) {
    return masked
  }
  if (masked === shielded) {
    return body
  }
  const parts: string[] = []
  let cursor = 0
  for (const [start, end] of shieldedRanges) {
    if (masked[start] === 'x') {
      parts.push(masked.slice(cursor, start), body.slice(start, end))
      cursor = end
    }
  }
  parts.push(masked.slice(cursor))
  return parts.join('')
}

/** Typed `text` with its Markdown code blocks (fenced and indented, or indented only when
 *  `indentedOnly` is true) blanked in place. The first words, also those after a sent reply's
 *  quote, are never indented code: a send trims its text, and the preview sees the draft without
 *  the quote. Run it before image markers go: the spaces they leave are no indent. */
export function blankMentionCodeBlocks(
  text: string,
  findCodeBlocks: FindCodeBlocks,
  indentedOnly = false
): string {
  if (
    findCodeBlocks === NO_CODE_BLOCKS ||
    !text.includes('@') ||
    !CODE_BLOCK_CANDIDATE.test(text)
  ) {
    return text
  }
  const lead = text.length - text.trimStart().length
  const trimmed = text.slice(lead)
  const replyQuote = nativeChatReplyQuoteOf(trimmed)
  if (replyQuote) {
    const restStart = text.length - replyQuote.rest.length
    const quotePrefix = indentedOnly
      ? text.slice(0, restStart)
      : text.slice(0, restStart).replace(/[^\r\n]/g, ' ')
    const restLead = replyQuote.rest.length - replyQuote.rest.trimStart().length
    const bodyStart = restStart + restLead
    const body = text.slice(bodyStart)
    const masked = blankBodyCodeBlocks(body, findCodeBlocks, indentedOnly)
    return indentedOnly && masked === body
      ? text
      : quotePrefix + text.slice(restStart, bodyStart) + masked
  }
  const masked = blankBodyCodeBlocks(trimmed, findCodeBlocks, indentedOnly)
  return masked === trimmed ? text : text.slice(0, lead) + masked
}

export function maskGroupMentionData(
  text: string,
  reply: boolean,
  findCodeBlocks?: FindCodeBlocks
): string {
  const codeBlanked = !reply && findCodeBlocks ? blankMentionCodeBlocks(text, findCodeBlocks) : text
  return maskProse(
    codeBlanked.replace(QUOTED_FILE_REFERENCES, blank),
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
    // Keep the punctuation next to a real name and the offsets of later handoffs.
    const example = match.groups?.example
    visible +=
      source.slice(from, start) +
      (example ? example.replaceAll('@', ' ') : ' '.repeat(pattern.lastIndex - start))
    from = pattern.lastIndex
  }
  return visible + source.slice(from)
}

// Native tab stops can leave no gap after a name. Keep the original tab for copying and delivery.
export function botGroupMentionDisplayText(text: string, findCodeBlocks: FindCodeBlocks): string {
  if (!text.includes('\t') || !text.includes('@')) {
    return text
  }
  const visible = maskGroupMentionData(text, false, findCodeBlocks)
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
