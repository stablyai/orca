import { decodeMarkdownEntity } from '../text/html-entities'
import { isHighSurrogate, isLowSurrogate } from '../text/surrogate-safe-text-slice'

const PUNCTUATION = /[\p{P}\p{S}]/u
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u
const WHITESPACE = /\s/
const ASCII_ALNUM = /[A-Za-z0-9]/
const WORD_CHAR = /\w/

export type DelimToken = {
  start: number
  char: '*' | '_' | '~'
  count: number
  origCount: number
  canOpen: boolean
  canClose: boolean
  literal?: { start: number; entities: { index: number; value: string }[] }
}

export type InlineToken = string | DelimToken
type OpenerEntry = { tokenIndex: number; token: DelimToken }

export function isEscapedAt(text: string, index: number): boolean {
  let start = index
  while (start > 0 && text.charCodeAt(start - 1) === 92) {
    start -= 1
  }
  return (index - start) % 2 === 1
}

/** Index span ends in O(n). Folded fences need overlapping candidates, even inside apparent comments. */
export function indexCodeSpans(text: string, allOpeners = false): Map<number, number> {
  const spans = new Map<number, number>()
  if (!text.includes('`')) {
    return spans
  }
  const runsByLength = new Map<number, number[]>()
  const runs: { start: number; length: number; escaped: boolean }[] = []
  for (let i = 0; i < text.length;) {
    if (text[i] !== '`') {
      i += 1
      continue
    }
    const start = i
    while (i < text.length && text[i] === '`') {
      i += 1
    }
    const length = i - start
    runs.push({ start, length, escaped: isEscapedAt(text, start) })
    const list = runsByLength.get(length) ?? []
    if (list.length === 0) {
      runsByLength.set(length, list)
    }
    list.push(start)
  }
  const cursorByLength = new Map<number, number>()
  const comments = !allOpeners && text.includes('<!--')
  let minStart = 0
  for (const { start, length, escaped } of runs) {
    const openStart = escaped ? start + 1 : start
    const openLength = start + length - openStart
    const list = openStart >= minStart && openLength > 0 ? runsByLength.get(openLength) : undefined
    if (!list) {
      continue
    }
    let cursor = cursorByLength.get(openLength) ?? 0
    while (cursor < list.length && list[cursor] <= start) {
      cursor += 1
    }
    cursorByLength.set(openLength, cursor)
    if (cursor < list.length) {
      const closeEnd = list[cursor] + openLength
      spans.set(openStart, closeEnd)
      if (!allOpeners && !comments) {
        minStart = closeEnd
      }
    }
  }
  return comments ? outsideComments(text, spans) : spans
}

// Only real code, after excluding pairs that cross a fence, can hide a comment opener.
function outsideComments(text: string, spans: Map<number, number>): Map<number, number> {
  const lastCommentClose = text.lastIndexOf('-->')
  let commentAt = lastCommentClose === -1 ? -1 : text.indexOf('<!--')
  let minStart = 0
  const visible = new Map<number, number>()
  for (const [openStart, closeEnd] of spans) {
    while (commentAt !== -1 && commentAt < openStart) {
      if (commentAt >= minStart && !isEscapedAt(text, commentAt)) {
        minStart = Math.max(minStart, findHtmlCommentEnd(text, commentAt, lastCommentClose))
      }
      commentAt = text.indexOf('<!--', Math.max(commentAt + 4, minStart))
    }
    if (openStart >= minStart) {
      visible.set(openStart, closeEnd)
      minStart = closeEnd
    }
  }
  return visible
}

// A tick pair spanning a fence can hide the next link/table or the end of a preceding link.
export function foldedProseSpans(
  text: string,
  spans: Map<number, number>,
  marker: '[' | '|'
): Map<number, number> {
  if (!spans.size || !text.includes(marker)) {
    return spans
  }
  const rowBreak = /\|\s*\|/y
  let nextStart = text.length
  let nextFence = text.length
  let limit = text.length
  let filtered: Map<number, number> | undefined
  for (let i = text.length - 1; i >= 0; i--) {
    if (text.startsWith('~~~', i) && (!i || /\s/.test(text[i - 1]))) {
      nextFence = i
      limit = Math.min(limit, nextStart)
    } else if (
      text[i] === marker &&
      !isEscapedAt(text, i) &&
      (marker === '[' || execAt(rowBreak, text, i))
    ) {
      nextStart = i
    } else if (marker === '[' && text[i] === ')' && !isEscapedAt(text, i)) {
      limit = Math.min(limit, nextFence)
    } else if (text[i] === '`' && (spans.get(i) ?? 0) > limit) {
      filtered ??= new Map(spans)
      filtered.delete(i)
    }
  }
  const candidates = filtered ?? spans
  return text.includes('<!--') ? outsideComments(text, candidates) : candidates
}

function adjacentChar(text: string, index: number, dir: -1 | 1): string {
  if (dir === -1 ? index <= 0 : index >= text.length) {
    return ''
  }
  const hi = dir === -1 ? index - 2 : index
  const wide =
    hi >= 0 &&
    hi + 1 < text.length &&
    isHighSurrogate(text.charCodeAt(hi)) &&
    isLowSurrogate(text.charCodeAt(hi + 1))
  const step = wide ? 2 : 1
  return dir === -1 ? text.slice(index - step, index) : text.slice(index, index + step)
}

function isAsciiAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isAsciiAlphaCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

export function isEscapableAsciiPunctCode(code: number): boolean {
  switch (code) {
    case 33: // !
    case 35: // #
    case 36: // $
    case 37: // %
    case 38: // &
    case 40: // (
    case 41: // )
    case 42: // *
    case 43: // +
    case 45: // -
    case 46: // .
    case 60: // <
    case 62: // >
    case 91: // [
    case 92: // \
    case 93: // ]
    case 95: // _
    case 96: // `
    case 123: // {
    case 124: // |
    case 125: // }
    case 126: // ~
      return true
    default:
      return false
  }
}

function isTrailingEmphasisPunctCode(code: number): boolean {
  switch (code) {
    case 33: // !
    case 34: // "
    case 39: // '
    case 44: // ,
    case 46: // .
    case 58: // :
    case 59: // ;
    case 63: // ?
    case 93: // ]
      return true
    default:
      return false
  }
}

export function hasInlineMarkdownTrigger(source: string): boolean {
  for (let i = 0; i < source.length; i += 1) {
    switch (source.charCodeAt(i)) {
      case 10: // \n
      case 35: // #
      case 38: // &
      case 42: // *
      case 60: // <
      case 91: // [
      case 92: // \
      case 95: // _
      case 96: // `
      case 126: // ~
        return true
    }
  }
  return false
}

function isWordCode(code: number): boolean {
  return code === 95 || isAsciiAlnumCode(code)
}

/** Match a single-identifier dunder (`__init__`, `__tests__`) in O(len) so neither `__` enters the opener stack. */
export function findDunderEnd(text: string, start: number): number {
  if (start > 0 && isWordCode(text.charCodeAt(start - 1))) {
    return -1
  }
  for (let i = start + 2; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      isAsciiAlnumCode(code) ||
      (code === 95 &&
        i > start + 2 &&
        i + 1 < text.length &&
        isAsciiAlnumCode(text.charCodeAt(i + 1)))
    ) {
      continue
    }
    if (code !== 95 || text.charCodeAt(i + 1) !== 95 || i <= start + 2) {
      return -1
    }
    const end = i + 2
    if (end < text.length && isWordCode(text.charCodeAt(end))) {
      return -1
    }
    // Leave TitleCase emphasis (`__Done__`) to delimiter resolution while preserving dunders (`__init__`, `__FILE__`).
    return /^[A-Z][a-z]+$/.test(text.slice(start + 2, i)) ? -1 : end
  }
  return -1
}

export function classifyDelimiter(text: string, start: number, end: number, char: '*' | '_' | '~') {
  const count = end - start
  const prev = adjacentChar(text, start, -1)
  const next = adjacentChar(text, end, 1)
  const prevIsSpace = !prev || WHITESPACE.test(prev)
  const nextIsSpace = !next || WHITESPACE.test(next)
  const prevIsPunct = PUNCTUATION.test(prev)
  const nextIsPunct = PUNCTUATION.test(next)
  const left = !nextIsSpace && (!nextIsPunct || prevIsSpace || prevIsPunct || CJK.test(prev))
  const right = !prevIsSpace && (!prevIsPunct || nextIsSpace || nextIsPunct || CJK.test(next))
  let canOpen = left
  let canClose = right
  if (char === '~' && count !== 2) {
    return null
  }
  if (char === '_') {
    canOpen = left && !WORD_CHAR.test(prev) && (!right || prevIsPunct)
    canClose = right && !WORD_CHAR.test(next) && (!left || nextIsPunct)
  } else if (char === '*') {
    // Keep path globs (`src/**/file.ts`, `src/*.ts`, `C:\repo\*.ts`) and inline math (`2*3*4`, `x**2`) verbatim,
    // while still allowing bold paths/URLs ending with `/` before sentence punctuation (`**https://x.com/**.`).
    const nextIsExt = next === '.' && end + 1 < text.length && WORD_CHAR.test(text[end + 1])
    if (
      ((prev === '/' || prev === '\\') && (next === '/' || next === '\\' || nextIsExt)) ||
      (ASCII_ALNUM.test(prev) &&
        ASCII_ALNUM.test(next) &&
        (count === 1 || /\d/.test(prev) || /\d/.test(next)))
    ) {
      return null
    }
  }
  return canOpen || canClose ? { start, char, count, origCount: count, canOpen, canClose } : null
}

/** O(n) CommonMark delimiter stack with monotonic token-index watermarks (`openersBottom`). */
export function matchDelimiters(tokens: InlineToken[], boundary?: number): number {
  let spanEnd = 0
  let openers: OpenerEntry[] | undefined
  let openersBottom: Map<string, number> | undefined
  for (let closerIdx = 0; closerIdx < tokens.length; closerIdx += 1) {
    const closer = tokens[closerIdx]
    if (typeof closer === 'string') {
      continue
    }
    while (closer.canClose && closer.count > 0 && openers !== undefined && openers.length > 0) {
      openersBottom ??= new Map<string, number>()
      const strong =
        closer.char !== '~' && closer.count === 2
          ? findOpener(openers, closer, closerIdx, openersBottom, true)
          : -1
      const slot =
        strong !== -1 ? strong : findOpener(openers, closer, closerIdx, openersBottom, false)
      if (slot === -1) {
        break
      }
      const opener = openers[slot].token
      if (boundary !== undefined && opener.start < boundary && closer.start >= boundary) {
        spanEnd = closer.start + closer.origCount
      }
      // A matched closing mark ends a wrapped URL. Keep URL-internal marks and references literal.
      if (closer.literal && opener.start < closer.literal.start) {
        for (const entity of closer.literal.entities) {
          tokens[entity.index] = entity.value
        }
        closer.literal.entities.length = 0
      }
      const used = opener.count >= 2 && closer.count >= 2 ? 2 : 1
      opener.count -= used
      closer.count -= used
      // Unmatched openers inside a closed span cannot pair past it.
      openers.length = opener.count === 0 ? slot : slot + 1
    }
    if (closer.count > 0 && closer.canOpen) {
      openers ??= []
      openers.push({ tokenIndex: closerIdx, token: closer })
    }
  }
  return spanEnd
}

export function resolveDelimiters(tokens: InlineToken[]): string {
  const len = tokens.length
  if (len === 0) {
    return ''
  }
  let hasDelim = false
  for (let i = 0; i < len; i += 1) {
    if (typeof tokens[i] !== 'string') {
      hasDelim = true
      break
    }
  }
  if (hasDelim) {
    matchDelimiters(tokens)
  }
  if (len === 1) {
    const only = tokens[0]
    return typeof only === 'string' ? only : only.count > 0 ? only.char.repeat(only.count) : ''
  }
  let out = ''
  for (let i = 0; i < len; i += 1) {
    const t = tokens[i]
    if (typeof t === 'string') {
      out += t
    } else if (t.count > 0) {
      out += t.char.repeat(t.count)
    }
  }
  return out
}

function findOpener(
  openers: readonly OpenerEntry[],
  closer: DelimToken,
  closerIdx: number,
  bottoms: Map<string, number>,
  strong: boolean
): number {
  const key = `${closer.char}:${strong ? 1 : 0}:${closer.origCount % 3}:${closer.canOpen ? 1 : 0}`
  const bottom = bottoms.get(key) ?? -1
  for (let slot = openers.length - 1; slot >= 0; slot -= 1) {
    const { tokenIndex, token: opener } = openers[slot]
    if (tokenIndex <= bottom) {
      break
    }
    if (
      opener.char !== closer.char ||
      opener.count === 0 ||
      (closer.char === '~' && (opener.count !== 2 || closer.count !== 2)) ||
      (strong && opener.count < 2) ||
      (closer.char !== '~' &&
        (opener.canClose || closer.canOpen) &&
        closer.origCount % 3 !== 0 &&
        (opener.origCount + closer.origCount) % 3 === 0)
    ) {
      continue
    }
    return slot
  }
  // Exclude only tokens strictly before closerIdx so a both-flanking token can still open for later closers.
  bottoms.set(key, closerIdx - 1)
  return -1
}

const BR_TAG = /<br\s*\/?>/iy
const AUTOLINK = /<((?:[a-z][a-z0-9+.-]{1,31}:\/\/|mailto:)[^\s<>]+)>/iy
const SLACK_LABELED_LINK = /<(?:https?:\/\/|mailto:)[^\s<>|]+\|([^<>]+)>/iy
// Use the same bounded CommonMark grammar in prose and Slack labels.
const HTML_ENTITY = /&(?:#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{0,31});/iy
const BARE_URL = /https?:\/\/[^\s<>()[\]]*/iy
const URL_END = /[\s<>]/
const WINDOWS_PATH = /(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._-]+\\)[^\s<>()]*/y

function trimTrailingEmphasisMarks(value: string): string {
  let end = value.length
  while (end > 0 && isTrailingEmphasisPunctCode(value.charCodeAt(end - 1))) {
    end -= 1
  }
  const punctStart = end
  while (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code !== 42 && code !== 95 && code !== 126) {
      break
    }
    end -= 1
  }
  return end < punctStart ? value.slice(0, end) : value
}

/** Windows paths/globs (`C:\repo\*.ts`, `\\server\share`) and bare URLs stay verbatim. */
export function literalAt(
  text: string,
  index: number,
  mayHaveWindowsPath = true,
  mayHaveBareUrl = true
): string {
  const code = text.charCodeAt(index)
  if (mayHaveWindowsPath) {
    const startsWindowsPath =
      (code === 92 &&
        text.charCodeAt(index + 1) === 92 &&
        (index === 0 || /[\s(*_~"'[=,:]/.test(text[index - 1]))) ||
      (isAsciiAlphaCode(code) &&
        text.charCodeAt(index + 1) === 58 &&
        text.charCodeAt(index + 2) === 92 &&
        (index === 0 || !isAsciiAlnumCode(text.charCodeAt(index - 1))))
    if (startsWindowsPath) {
      return trimTrailingEmphasisMarks(execAt(WINDOWS_PATH, text, index)?.[0] ?? '')
    }
  }
  if (
    mayHaveBareUrl &&
    (code === 104 || code === 72) &&
    (text.charCodeAt(index + 1) | 32) === 116 &&
    (index === 0 || !isAsciiAlnumCode(text.charCodeAt(index - 1)))
  ) {
    return trimTrailingEmphasisMarks(execAt(BARE_URL, text, index)?.[0] ?? '')
  }
  return ''
}

// Shield references in query arrays, IPv6 and balanced paths without swallowing adjacent Markdown.
export function literalTailEnd(text: string, start: number): number {
  if (text[start] !== '[' && text[start] !== '(') {
    return start
  }
  let parens = 0
  let brackets = 0
  let end = start
  for (; end < text.length; end += 1) {
    const ch = text[end]
    if (URL_END.test(ch) || (ch === ')' && !parens) || (ch === ']' && !brackets)) {
      break
    }
    parens += ch === '(' ? 1 : ch === ')' ? -1 : 0
    brackets += ch === '[' ? 1 : ch === ']' ? -1 : 0
  }
  return end
}

export function execAt(regex: RegExp, text: string, index: number): RegExpExecArray | null {
  regex.lastIndex = index
  return regex.exec(text)
}

/** End offset after a closed HTML comment starting at `start` (`<!--...-->`, `<!-->`, `<!--->`), or -1. */
export function findHtmlCommentEnd(text: string, start: number, lastClose: number): number {
  if (text.startsWith('<!-->', start)) {
    return start + 5
  }
  if (text.startsWith('<!--->', start)) {
    return start + 6
  }
  if (start + 4 > lastClose) {
    return -1
  }
  const close = text.indexOf('-->', start + 4)
  return close === -1 ? -1 : close + 3
}

/** Matches an inline HTML comment, entity, `<br>`, Slack link, or autolink at `index`, or null. */
export function matchAngleToken(
  text: string,
  index: number,
  lastCommentClose: number
): { replacement: string; end: number; slackLabel?: boolean } | null {
  if (text[index] === '&') {
    const entity = execAt(HTML_ENTITY, text, index)
    return entity
      ? { replacement: decodeMarkdownEntity(entity[0]), end: index + entity[0].length }
      : null
  }
  if (text.startsWith('<!--', index)) {
    const end = findHtmlCommentEnd(text, index, lastCommentClose)
    if (end !== -1) {
      return { replacement: '', end }
    }
  }
  const slack = execAt(SLACK_LABELED_LINK, text, index)
  const match = slack ?? execAt(BR_TAG, text, index) ?? execAt(AUTOLINK, text, index)
  if (!match) {
    return null
  }
  return {
    replacement: match[1]?.trim() ?? ' ',
    slackLabel: Boolean(slack),
    end: index + match[0].length
  }
}
