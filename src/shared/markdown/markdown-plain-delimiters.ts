import { isHighSurrogate, isLowSurrogate } from '../text/surrogate-safe-text-slice'

const PUNCTUATION = /[\p{P}\p{S}]/u
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u
const WHITESPACE = /\s/
const ASCII_ALNUM = /[A-Za-z0-9]/
const WORD_CHAR = /\w/

export type DelimToken = {
  kind: 'delim'
  char: '*' | '_' | '~'
  count: number
  origCount: number
  canOpen: boolean
  canClose: boolean
}

export type InlineToken = { kind: 'text'; text: string } | DelimToken
type OpenerEntry = { tokenIndex: number; token: DelimToken }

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
    let backslashes = 0
    while (start - 1 - backslashes >= 0 && text[start - 1 - backslashes] === '\\') {
      backslashes += 1
    }
    while (i < text.length && text[i] === '`') {
      i += 1
    }
    const length = i - start
    runs.push({ start, length, escaped: backslashes % 2 === 1 })
    const list = runsByLength.get(length)
    if (list) {
      list.push(start)
    } else {
      runsByLength.set(length, [start])
    }
  }

  const cursorByLength = new Map<number, number>()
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
  return dir === -1
    ? text.slice(index - (wide ? 2 : 1), index)
    : text.slice(index, index + (wide ? 2 : 1))
}

/** Match a single-identifier dunder (`__init__`, `__tests__`) in O(len) so neither `__` enters the opener stack. */
export function findDunderEnd(text: string, start: number): number {
  if (start > 0 && WORD_CHAR.test(text[start - 1])) {
    return -1
  }
  for (let i = start + 2; i < text.length;) {
    if (
      ASCII_ALNUM.test(text[i]) ||
      (text[i] === '_' && i > start + 2 && ASCII_ALNUM.test(text[i + 1] ?? ''))
    ) {
      i += 1
    } else if (text[i] === '_' && text[i + 1] === '_') {
      const end = i + 2
      return i > start + 2 && text[end] !== '_' && !(end < text.length && WORD_CHAR.test(text[end]))
        ? end
        : -1
    } else {
      return -1
    }
  }
  return -1
}

export function classifyDelimiter(
  text: string,
  start: number,
  end: number,
  char: '*' | '_' | '~'
): DelimToken | null {
  const count = end - start
  const prev = adjacentChar(text, start, -1)
  const next = adjacentChar(text, end, 1)
  const prevIsSpace = !prev || WHITESPACE.test(prev)
  const nextIsSpace = !next || WHITESPACE.test(next)
  const prevIsPunct = Boolean(prev) && PUNCTUATION.test(prev)
  const nextIsPunct = Boolean(next) && PUNCTUATION.test(next)
  const prevIsCjk = Boolean(prev) && CJK.test(prev)
  const nextIsCjk = Boolean(next) && CJK.test(next)
  const left = !nextIsSpace && (!nextIsPunct || prevIsSpace || prevIsPunct || prevIsCjk)
  const right = !prevIsSpace && (!prevIsPunct || nextIsSpace || nextIsPunct || nextIsCjk)

  let canOpen = left
  let canClose = right
  if (char === '~') {
    if (count !== 2) {
      return null
    }
  } else if (char === '_') {
    canOpen = left && !(prev && WORD_CHAR.test(prev)) && (!right || prevIsPunct)
    canClose = right && !(next && WORD_CHAR.test(next)) && (!left || nextIsPunct)
  } else {
    // Keep path globs (`src/**/file.ts`, `src/*.ts`, `C:\repo\*.ts`) and inline math (`2*3*4`, `x**2`) verbatim,
    // while still allowing bold paths/URLs ending with `/` before sentence punctuation (`**https://x.com/**.`).
    const nextIsExt = next === '.' && end + 1 < text.length && WORD_CHAR.test(text[end + 1])
    if (
      ((prev === '/' || prev === '\\') && (next === '/' || next === '\\' || nextIsExt)) ||
      (prev && next && ASCII_ALNUM.test(prev) && ASCII_ALNUM.test(next))
    ) {
      return null
    }
  }
  return canOpen || canClose
    ? { kind: 'delim', char, count, origCount: count, canOpen, canClose }
    : null
}

/** O(n) CommonMark delimiter stack with monotonic token-index watermarks (`openersBottom`). */
export function resolveDelimiters(tokens: InlineToken[]): string {
  const openers: OpenerEntry[] = []
  const openersBottom = new Map<string, number>()

  for (let closerIdx = 0; closerIdx < tokens.length; closerIdx += 1) {
    const closer = tokens[closerIdx]
    if (closer.kind !== 'delim') {
      continue
    }
    while (closer.canClose && closer.count > 0) {
      const strong =
        closer.char !== '~' && closer.count === 2
          ? scanOpenerSlot(openers, closer, closerIdx, openersBottom, true)
          : -1
      const slot =
        strong !== -1 ? strong : scanOpenerSlot(openers, closer, closerIdx, openersBottom, false)
      if (slot === -1) {
        break
      }
      const opener = openers[slot].token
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

  return tokens
    .map((t) => (t.kind === 'text' ? t.text : t.count > 0 ? t.char.repeat(t.count) : ''))
    .join('')
}

function scanOpenerSlot(
  openers: readonly OpenerEntry[],
  closer: DelimToken,
  closerIdx: number,
  openersBottom: Map<string, number>,
  requireStrong: boolean
): number {
  const key = `${closer.char}:${requireStrong ? 1 : 0}:${closer.origCount % 3}:${closer.canOpen ? 1 : 0}`
  const bottom = openersBottom.get(key) ?? -1
  for (let slot = openers.length - 1; slot >= 0; slot -= 1) {
    const { tokenIndex, token: opener } = openers[slot]
    if (tokenIndex <= bottom) {
      break
    }
    if (
      opener.char !== closer.char ||
      opener.count === 0 ||
      (closer.char === '~' && (opener.count !== 2 || closer.count !== 2)) ||
      (requireStrong && opener.count < 2)
    ) {
      continue
    }
    if (
      closer.char !== '~' &&
      (opener.canClose || closer.canOpen) &&
      closer.origCount % 3 !== 0 &&
      (opener.origCount + closer.origCount) % 3 === 0
    ) {
      continue
    }
    return slot
  }
  // Exclude only tokens strictly before closerIdx so a both-flanking token can still open for later closers.
  openersBottom.set(key, closerIdx - 1)
  return -1
}
