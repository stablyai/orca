import { isProseUrlTerminator } from '../text/prose-url-boundary'

const URL_STOP = /[\s<>"'\x60]/
const STARTS_CJK_WORD = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u
const MARKDOWN_URL_STOP = /\s/
const MAX_MARKDOWN_TARGET_CHARS = 4096

type MarkdownDelimiters = { ends: Int32Array; uriStops: Int32Array }
export type MarkdownValidation = { delimiters?: MarkdownDelimiters }
export type MarkdownReference = { end: number; titleStart?: number }

export function isMarkdownEscape(text: string, index: number): boolean {
  const code = text.charCodeAt(index + 1)
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  )
}

function isInvalidMarkdownUriChar(char: string): boolean {
  const code = char.charCodeAt(0)
  return code < 0x20 || code === 0x7f || /[<>"\x60]/.test(char)
}

// Index delimiters once so rejected titles cannot repeatedly walk overlapping suffixes.
function indexMarkdownDelimiters(text: string): MarkdownDelimiters {
  const ends = new Int32Array(text.length)
  const uriStops = new Int32Array(text.length)
  const openings = new Int32Array(Math.min(text.length, MAX_MARKDOWN_TARGET_CHARS))
  let first = 0
  let count = 0
  let singleQuote = -1
  let doubleQuote = -1
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '\\' && isMarkdownEscape(text, index)) {
      index++
      continue
    }
    if (MARKDOWN_URL_STOP.test(char)) {
      const start = index
      while (index < text.length && MARKDOWN_URL_STOP.test(text[index])) {
        uriStops[index++] = 1
      }
      for (let space = start; space < index; space++) {
        ends[space] = index + 1
      }
      index--
      continue
    }
    if (isInvalidMarkdownUriChar(char)) {
      uriStops[index] = 1
    }
    if (char === '(') {
      if (count === openings.length) {
        first = (first + 1) % openings.length
        count--
      }
      openings[(first + count) % openings.length] = index
      count++
    } else if (char === ')' && count > 0) {
      count--
      const opening = openings[(first + count) % openings.length]
      if (index - opening < MAX_MARKDOWN_TARGET_CHARS) {
        ends[opening] = index + 1
      }
    } else if (char === "'") {
      if (singleQuote >= 0) {
        ends[singleQuote] = index + 1
      }
      singleQuote = index
    } else if (char === '"') {
      if (doubleQuote >= 0) {
        ends[doubleQuote] = index + 1
      }
      doubleQuote = index
    }
  }
  let nextStop = text.length
  for (let index = text.length - 1; index >= 0; index--) {
    if (uriStops[index] === 1) {
      nextStop = index
    }
    uriStops[index] = nextStop
  }
  return { ends, uriStops }
}

function afterMarkdownSpace(text: string, index: number, delimiters: MarkdownDelimiters): number {
  return MARKDOWN_URL_STOP.test(text[index] ?? '') ? delimiters.ends[index] - 1 : index
}

function markdownTitleEnd(
  text: string,
  start: number,
  limit: number,
  delimiters: MarkdownDelimiters
): number | undefined {
  const index = afterMarkdownSpace(text, start, delimiters)
  if (index >= limit) {
    return undefined
  }
  if (text[index] === ')') {
    return index + 1
  }
  const opening = text[index]
  if (opening !== '"' && opening !== "'" && opening !== '(') {
    return undefined
  }
  const closing = delimiters.ends[index] - 1
  if (closing <= index || closing >= limit) {
    return undefined
  }
  const end = afterMarkdownSpace(text, closing + 1, delimiters)
  return end < limit && text[end] === ')' ? end + 1 : undefined
}

export function markdownReferenceEnd(
  text: string,
  start: number,
  targetStart: number,
  validation: MarkdownValidation
): MarkdownReference | undefined {
  const limit = Math.min(text.length, targetStart + MAX_MARKDOWN_TARGET_CHARS)
  for (let index = start; index < limit; index++) {
    const char = text[index]
    if (char === '\\' && isMarkdownEscape(text, index)) {
      index++
      continue
    }
    if (MARKDOWN_URL_STOP.test(char)) {
      const delimiters = (validation.delimiters ??= indexMarkdownDelimiters(text))
      const end = markdownTitleEnd(text, index, limit, delimiters)
      return end === undefined ? undefined : { end, titleStart: index }
    }
    if (isInvalidMarkdownUriChar(char)) {
      return undefined
    }
    if (char === '(') {
      const delimiters = (validation.delimiters ??= indexMarkdownDelimiters(text))
      const stop = delimiters.uriStops[index] ?? text.length
      const closing = delimiters.ends[index] - 1
      if (closing <= index || closing >= limit || closing >= stop) {
        return undefined
      }
      index = closing
    } else if (char === ')') {
      return { end: index + 1 }
    }
  }
  return undefined
}

export function urlRunEnd(text: string, start: number): number {
  for (let index = start; index < text.length; index++) {
    if (URL_STOP.test(text[index])) {
      return index
    }
  }
  return text.length
}

// Chinese and Japanese put no space after a URL. Curly quotes, dashes and ellipses occur in other languages' URLs, so they count only before such text.
function endsUrlInProse(text: string, index: number): boolean {
  const char = text[index]
  return (
    char > '\x7f' &&
    isProseUrlTerminator(char) &&
    (char >= '\u3000' || STARTS_CJK_WORD.test(text.slice(index + 1, index + 3)))
  )
}

// A link's destination stays whole, also when the link is glued to another URL.
export function remoteUrlEnd(
  text: string,
  start: number,
  runEnd: number,
  validation: MarkdownValidation
): number {
  for (let index = start; index < runEnd; index++) {
    if (endsUrlInProse(text, index)) {
      return index
    }
    if (text.startsWith('](', index)) {
      const link = markdownReferenceEnd(text, index + 2, index + 2, validation)
      index = link ? link.end - 1 : index
    }
  }
  return runEnd
}

export function escapedAt(text: string, index: number): boolean {
  let backslashes = 0
  while (index > 0 && text[--index] === '\\') {
    backslashes++
  }
  return backslashes % 2 !== 0
}

export function targetOf(raw: string): string {
  const trimmed = stripMarkdownTitle(raw.trim())
  return trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1) : trimmed
}

function stripMarkdownTitle(target: string): string {
  const close = target.at(-1)
  const open = close === '"' ? '"' : close === "'" ? "'" : close === ')' ? '(' : null
  if (open === null || escapedAt(target, target.length - 1)) {
    return target
  }
  for (let index = target.length - 2; index >= 1; index--) {
    const char = target[index]
    if ((char === open || char === close) && !escapedAt(target, index)) {
      return char === open && MARKDOWN_URL_STOP.test(target[index - 1]!)
        ? target.slice(0, index).trimEnd()
        : target
    }
  }
  return target
}

const PATH_CONTINUATION_BREAK = /[\n\r<>'"`|=;,\u3000-\u303f\uff00-\uff65\u2018-\u201d]/
const NON_COMPONENT_BEFORE_SEP = /[\s\\/([{<>'"`|=;,]/
const HOLDS_HOME = /~[\\/]|\$HOME[\\/]|[\\/](?:Users|home|root)[\\/]/i
const MAX_CONTINUATION_CHARS = 4096

/** True when a `/...` root continues a kept home path past a parenthesized folder (e.g. `~/My Docs/(draft)/tmp/f.txt`). */
export function isPathContinuation(text: string, start: number, reducedEnd = 0): boolean {
  const minIndex = Math.max(reducedEnd, start - MAX_CONTINUATION_CHARS)
  if (start <= minIndex || !/[\\/]/.test(text[start]!) || text[start - 1] !== ')') {
    return false
  }
  let pos = start - 1
  let depth = 0
  for (; pos >= minIndex && !/[\n\r]/.test(text[pos]!); pos--) {
    depth += text[pos] === ')' ? 1 : text[pos] === '(' ? -1 : 0
    if (depth === 0) {
      break
    }
  }
  if (depth !== 0 || pos <= minIndex || text[pos - 1] === ']') {
    return false
  }
  for (pos--; pos >= minIndex && !/[\\/]/.test(text[pos]!); pos--) {
    if (/\s/.test(text[pos]!) || PATH_CONTINUATION_BREAK.test(text[pos]!)) {
      return false
    }
  }
  const componentEnd = pos + 1
  while (pos > minIndex && /[\\/]/.test(text[pos - 1]!)) {
    pos--
  }
  if (pos <= minIndex || NON_COMPONENT_BEFORE_SEP.test(text[pos - 1]!)) {
    return false
  }
  let runStart = pos
  while (runStart > minIndex && !PATH_CONTINUATION_BREAK.test(text[runStart - 1]!)) {
    runStart--
  }
  return HOLDS_HOME.test(text.slice(runStart, componentEnd))
}
