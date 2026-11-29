// Markdown reference boundaries for slack-local-paths.ts: delimiter index, titles, escapes.
const MARKDOWN_URL_STOP = /\s/
const MAX_MARKDOWN_TARGET_CHARS = 4096

// `labels[i]` is 1 where an unescaped `]` closes an unescaped `[` in the same paragraph.
type MarkdownDelimiters = { ends: Int32Array; uriStops: Int32Array; labels: Uint8Array }
export type MarkdownValidation = { delimiters?: MarkdownDelimiters }
type MarkdownReference = { end: number; titleStart?: number }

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
  const labels = new Uint8Array(text.length)
  const openings = new Int32Array(Math.min(text.length, MAX_MARKDOWN_TARGET_CHARS))
  let brackets: number[] = []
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
      let lines = 0
      while (index < text.length && MARKDOWN_URL_STOP.test(text[index])) {
        lines += text[index] === '\n' ? 1 : 0
        uriStops[index++] = 1
      }
      if (lines > 1) {
        brackets = []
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
    if (char === '[') {
      brackets.push(index)
    } else if (char === ']' && brackets.pop() !== undefined) {
      labels[index] = 1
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
  return { ends, uriStops, labels }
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
    // A `](` (escaped or not) starts another reference; leave it to the scan, as in prose.
    if (char === ']' && text[index + 1] === '(') {
      return undefined
    }
    if (char === '\\' && isMarkdownEscape(text, index)) {
      index++
      if (text[index] === ']' && text[index + 1] === '(') {
        return undefined
      }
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

export function escapedAt(text: string, index: number): boolean {
  let backslashes = 0
  while (index > 0 && text[--index] === '\\') {
    backslashes++
  }
  return backslashes % 2 !== 0
}

// A remote URL after a label's `](` is a destination even when the label is beyond LABEL's reach.
export function opensDestination(
  text: string,
  index: number,
  validation: MarkdownValidation
): boolean {
  while (index > 0 && MARKDOWN_URL_STOP.test(text[index - 1])) {
    index--
  }
  if (text[index - 1] !== '(' || text[index - 2] !== ']') {
    return false
  }
  return (validation.delimiters ??= indexMarkdownDelimiters(text)).labels[index - 2] === 1
}
