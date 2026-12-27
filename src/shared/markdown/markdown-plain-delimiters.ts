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
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy
const SLACK_LABELED_LINK = /<(?:https?:\/\/|mailto:)[^\s<>|]+\|([^<>]+)>/iy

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

/** Matches an inline HTML comment, `<br>`, Slack link, or autolink at `index`, or null. */
export function matchAngleToken(
  text: string,
  index: number,
  lastCommentClose: number
): { replacement: string; end: number } | null {
  if (text.startsWith('<!--', index)) {
    const end = findHtmlCommentEnd(text, index, lastCommentClose)
    if (end !== -1) {
      return { replacement: '', end }
    }
  }
  const match =
    execAt(BR_TAG, text, index) ??
    execAt(SLACK_LABELED_LINK, text, index) ??
    execAt(AUTOLINK, text, index)
  return match
    ? { replacement: match[1] !== undefined ? match[1].trim() : ' ', end: index + match[0].length }
    : null
}

const FLATTENED_FENCE_LANG = /([a-z][a-z0-9_+.#-]{0,23})(?:\s+|$)/iy

// Common fenced code block info tags so flattened single-line summaries drop ` ```ts ` without eating real code.
const KNOWN_FENCE_LANGUAGES = new Set(
  'astro bash c cmake console cpp cs csharp css csv dart diff dockerfile elixir env fish go graphql hcl html http ini java javascript js json jsonc jsx kotlin latex log lua make makefile markdown md mermaid nix objc output perl php plaintext powershell prisma proto protobuf ps1 py python r rb regex rs ruby rust scala scss sh shell solidity sql svelte swift terraform tex text toml ts tsx txt typescript vue xml yaml yml zig zsh'.split(
    ' '
  )
)

export function stripFenceLang(content: string): string {
  const m = execAt(FLATTENED_FENCE_LANG, content, 0)
  return (
    m && KNOWN_FENCE_LANGUAGES.has(m[1].toLowerCase()) ? content.slice(m[0].length) : content
  ).trim()
}

type TildeCloseRun = { start: number; end: number; len: number; suffixMax: number }

/** O(n) matcher for flattened tilde fences (`~~~lang ... ~~~` or unclosed `~~~lang ...`). */
export function createTildeFenceMatcher(
  text: string
): (
  ch: string,
  openStart: number,
  runEnd: number
) => { text: string; end: number; unclosed?: boolean } | null {
  if (!text.includes('~~~')) {
    return () => null
  }
  const closers: TildeCloseRun[] = []
  for (let i = 0; i < text.length;) {
    if (text[i] !== '~') {
      i += 1
      continue
    }
    const start = i
    while (i < text.length && text[i] === '~') {
      i += 1
    }
    const len = i - start
    if (
      len >= 3 &&
      start > 0 &&
      WHITESPACE.test(text[start - 1]) &&
      (i === text.length || WHITESPACE.test(text[i]))
    ) {
      closers.push({ start, end: i, len, suffixMax: len })
    }
  }
  for (let i = closers.length - 2; i >= 0; i -= 1) {
    closers[i].suffixMax = Math.max(closers[i].len, closers[i + 1].suffixMax)
  }
  let cursor = 0
  return (ch, openStart, runEnd) => {
    const runLen = runEnd - openStart
    if (ch !== '~' || runLen < 3 || (openStart > 0 && !WHITESPACE.test(text[openStart - 1]))) {
      return null
    }
    while (cursor < closers.length && closers[cursor].start < runEnd) {
      cursor += 1
    }
    if (cursor < closers.length && closers[cursor].suffixMax >= runLen) {
      while (closers[cursor].len < runLen) {
        cursor += 1
      }
      const close = closers[cursor]
      cursor += 1
      return { text: stripFenceLang(text.slice(runEnd, close.start)), end: close.end }
    }
    const m = execAt(FLATTENED_FENCE_LANG, text, runEnd)
    if (m && KNOWN_FENCE_LANGUAGES.has(m[1].toLowerCase())) {
      return { text: text.slice(runEnd + m[0].length).trim(), end: text.length, unclosed: true }
    }
    return null
  }
}
