import htmlNamedEntities from '../text/html-named-entities.json'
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
}

export type InlineToken = string | DelimToken
type OpenerEntry = { tokenIndex: number; token: DelimToken }

function isEscapedAt(text: string, index: number): boolean {
  let start = index
  while (start > 0 && text[start - 1] === '\\') {
    start -= 1
  }
  return (index - start) % 2 === 1
}

/** O(n) precomputed code-span end offsets: escaped backticks cannot open, but can close a span. */
export function indexCodeSpans(text: string): Map<number, number> {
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
  const lastCommentClose = text.includes('<!--') ? text.lastIndexOf('-->') : -1
  let commentAt = lastCommentClose === -1 ? -1 : text.indexOf('<!--')
  let minStart = 0
  for (const { start, length, escaped } of runs) {
    const openStart = escaped ? start + 1 : start
    while (commentAt !== -1 && commentAt < openStart) {
      if (commentAt >= minStart && !isEscapedAt(text, commentAt)) {
        minStart = Math.max(minStart, findHtmlCommentEnd(text, commentAt, lastCommentClose))
      }
      commentAt = text.indexOf('<!--', Math.max(commentAt + 4, minStart))
    }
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
      minStart = closeEnd
    }
  }
  return spans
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

/** Match a single-identifier dunder (`__init__`, `__tests__`) in O(len) so neither `__` enters the opener stack. */
export function findDunderEnd(text: string, start: number): number {
  if (start > 0 && WORD_CHAR.test(text[start - 1])) {
    return -1
  }
  for (let i = start + 2; i < text.length; i += 1) {
    if (
      ASCII_ALNUM.test(text[i]) ||
      (text[i] === '_' && i > start + 2 && ASCII_ALNUM.test(text[i + 1] ?? ''))
    ) {
      continue
    }
    if (text[i] !== '_' || text[i + 1] !== '_' || i <= start + 2) {
      return -1
    }
    const end = i + 2
    if (WORD_CHAR.test(text[end] ?? '')) {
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
  const openers: OpenerEntry[] = []
  const openersBottom = new Map<string, number>()
  for (let closerIdx = 0; closerIdx < tokens.length; closerIdx += 1) {
    const closer = tokens[closerIdx]
    if (typeof closer === 'string') {
      continue
    }
    while (closer.canClose && closer.count > 0) {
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
      const used = opener.count >= 2 && closer.count >= 2 ? 2 : 1
      opener.count -= used
      closer.count -= used
      // Unmatched openers inside a closed span cannot pair past it.
      openers.length = opener.count === 0 ? slot : slot + 1
    }
    if (closer.count > 0 && closer.canOpen) {
      openers.push({ tokenIndex: closerIdx, token: closer })
    }
  }
  return spanEnd
}

export function resolveDelimiters(tokens: InlineToken[]): string {
  matchDelimiters(tokens)
  return tokens
    .map((t) => (typeof t === 'string' ? t : t.count > 0 ? t.char.repeat(t.count) : ''))
    .join('')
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
const URI_SCHEME = '[a-z][a-z0-9+.-]{1,31}'
const AUTOLINK = new RegExp(`<(${URI_SCHEME}:[^\\s<>]+)>`, 'iy')
const SLACK_LABELED_LINK = /<(?:https?:\/\/|mailto:)[^\s<>|]+\|([^<>]+)>/iy
const BARE_URL_SCHEME = new RegExp(`${URI_SCHEME}:\\/\\/`, 'iy')
// Bounded to CommonMark entity lengths so malformed `&...` never rescans long suffixes.
const HTML_ENTITY = /&(?:#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{0,31});/iy
const HTML_ENTITY_GLOBAL = /&(?:#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{0,31});/gi
const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = htmlNamedEntities

function isInvalidNumericCodePoint(code: number): boolean {
  return (
    code <= 0x08 ||
    code === 0x0b ||
    (code >= 0x0e && code <= 0x1f) ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0xd800 && code <= 0xdfff) ||
    (code >= 0xfdd0 && code <= 0xfdef) ||
    (code & 0xffff) === 0xfffe ||
    (code & 0xffff) === 0xffff ||
    code > 0x10ffff
  )
}

function decodeMarkdownEntity(entity: string): string {
  if (entity[1] === '#') {
    const code =
      entity[2] === 'x' || entity[2] === 'X'
        ? Number.parseInt(entity.slice(3, -1), 16)
        : Number.parseInt(entity.slice(2, -1), 10)
    return isInvalidNumericCodePoint(code) ? '\ufffd' : String.fromCodePoint(code)
  }
  const name = entity.slice(1, -1)
  return Object.hasOwn(HTML_NAMED_ENTITIES, name) ? HTML_NAMED_ENTITIES[name] : entity
}

/** Scans a bare `scheme://...` URL at `index`, keeping balanced parentheses and brackets. */
export function scanBareUrl(text: string, index: number): string {
  const scheme = execAt(BARE_URL_SCHEME, text, index)
  if (!scheme) {
    return ''
  }
  const hostStart = index + scheme[0].length
  let end = hostStart
  let openParens = 0
  let openBrackets = 0
  while (end < text.length) {
    const ch = text[end]
    if (/[\s<>]/.test(ch)) {
      break
    }
    if (ch === '(') {
      openParens += 1
    } else if (ch === ')') {
      if (openParens === 0) {
        break
      }
      openParens -= 1
    } else if (ch === '[') {
      openBrackets += 1
    } else if (ch === ']') {
      if (openBrackets === 0) {
        break
      }
      openBrackets -= 1
    }
    end += 1
  }
  return end > hostStart ? text.slice(index, end) : ''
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
): { replacement: string; end: number } | null {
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
  if (slack) {
    const label = slack[1].trim().replace(HTML_ENTITY_GLOBAL, decodeMarkdownEntity)
    return { replacement: label, end: index + slack[0].length }
  }
  const match = execAt(BR_TAG, text, index) ?? execAt(AUTOLINK, text, index)
  return match
    ? { replacement: match[1] !== undefined ? match[1].trim() : ' ', end: index + match[0].length }
    : null
}
