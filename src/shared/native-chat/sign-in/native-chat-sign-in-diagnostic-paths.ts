const HOME_PREFIX_RE = /(?<![A-Za-z0-9._-])(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])/gi
const URL_SCHEME_START_RE = /^[a-z][a-z0-9+.-]*:\/\//i
const MAX_STOPWORD_LOOKAHEAD_TOKENS = 4

const PROSE_STOPWORDS = new Set(
  'a an and are as at be because before but by cannot checking could denied during error expected failed for from had has have in into is loading missing no not of on opening or reading running saving since starting that the then to trying until using via was were when where which while with writing'.split(
    ' '
  )
)

function isLineBreak(ch: string): boolean {
  return ch === '\n' || ch === '\r'
}

function isTokenStop(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\t' ||
    ch === '\n' ||
    ch === '\r' ||
    ch === '"' ||
    ch === "'" ||
    ch === '<' ||
    ch === '>' ||
    ch === ',' ||
    ch === ';' ||
    ch === '!' ||
    ch === '?' ||
    ch === ')' ||
    ch === ']' ||
    ch === '}'
  )
}

function isAbsoluteRootStart(text: string, idx: number): boolean {
  const ch = text[idx]
  if (ch === '/' || ch === '\\') {
    return true
  }
  return (
    idx + 2 < text.length &&
    /[A-Za-z]/.test(ch ?? '') &&
    text[idx + 1] === ':' &&
    (text[idx + 2] === '\\' || text[idx + 2] === '/')
  )
}

function scanTokenEnd(text: string, start: number, isWindows: boolean): number {
  let i = start
  while (i < text.length) {
    const ch = text[i]!
    // On POSIX paths, treat raw backslashes as token stops so escaped sequences (e.g. `\n`) are never eaten.
    if (isTokenStop(ch) || (!isWindows && ch === '\\')) {
      break
    }
    if (ch === ':' && (!isWindows || i > start + 1)) {
      const next = text[i + 1]
      if (next === undefined || next === ' ' || next === '\t' || isLineBreak(next)) {
        break
      }
    }
    i += 1
  }
  while (i > start && text[i - 1] === '.') {
    i -= 1
  }
  return i
}

/**
 * Bounded lookahead (<=4 tokens on the same line) after any stopword/clause word (C4-F2T):
 * if a plausible relative path segment containing `/` or `\` follows before any absolute root
 * (`/etc/hosts`, `D:\foo`), URL scheme, or punctuation delimiter (e.g. `/Users/Alice while Smith/project`),
 * returns the end index of that segment so the scanner fails closed; otherwise returns -1 so prose stays intact.
 */
function findRelativePathContinuationAfterStopword(
  text: string,
  fromIdx: number,
  isWindows: boolean
): number {
  let pos = fromIdx
  let inspected = 0
  while (
    inspected < MAX_STOPWORD_LOOKAHEAD_TOKENS &&
    pos < text.length &&
    (text[pos] === ' ' || text[pos] === '\t')
  ) {
    let nextStart = pos
    while (nextStart < text.length && (text[nextStart] === ' ' || text[nextStart] === '\t')) {
      nextStart += 1
    }
    if (
      nextStart >= text.length ||
      isLineBreak(text[nextStart]!) ||
      isAbsoluteRootStart(text, nextStart)
    ) {
      return -1
    }
    const nextEnd = scanTokenEnd(text, nextStart, isWindows)
    if (nextEnd <= nextStart) {
      return -1
    }
    const token = text.slice(nextStart, nextEnd)
    if (URL_SCHEME_START_RE.test(token)) {
      return -1
    }
    if (token.includes('/') || (isWindows && token.includes('\\'))) {
      return nextEnd
    }
    inspected += 1
    pos = nextEnd
  }
  return -1
}

/**
 * Linear-time home path scrubber (N7 + C3-F3 + C4-F2T):
 * - Case-insensitive POSIX (`/Users/`, `/home/`, `/users/`) and Windows (`C:\Users\`, `c:\users\`).
 * - Quoted paths redact `<prefix><user>` to `~`.
 * - Simple unquoted home paths redact `<prefix><user>` to `~` without swallowing prose or sibling paths.
 * - Unquoted home paths with spaces — including stopwords or clause words like
 *   `/Users/Alice and Smith/project` or `/Users/Alice while Smith/project` — fail closed to `[hidden]`.
 */
export function redactHomePathsLinear(input: string, hiddenPlaceholder: string): string {
  HOME_PREFIX_RE.lastIndex = 0
  let match = HOME_PREFIX_RE.exec(input)
  if (!match) {
    return input
  }

  const parts: string[] = []
  let cursor = 0

  while (match !== null) {
    const start = match.index
    if (start < cursor) {
      match = HOME_PREFIX_RE.exec(input)
      continue
    }
    const prefix = match[0]
    const prefixEnd = start + prefix.length
    const isWindows = prefix[0] !== '/'
    const prevCh = start > 0 ? input[start - 1] : ''

    if (prevCh === '"' || prevCh === "'") {
      let i = prefixEnd
      let hitSep = false
      while (i < input.length && input[i] !== prevCh && !isLineBreak(input[i]!)) {
        const ch = input[i]!
        if (ch === '/' || (isWindows && ch === '\\')) {
          hitSep = true
          break
        }
        i += 1
      }
      parts.push(input.slice(cursor, start), hitSep ? '~' : hiddenPlaceholder)
      cursor = i
      HOME_PREFIX_RE.lastIndex = cursor
      match = HOME_PREFIX_RE.exec(input)
      continue
    }

    let segEnd = prefixEnd
    let hitSep = false
    while (segEnd < input.length) {
      const ch = input[segEnd]!
      if (ch === '/' || (isWindows && ch === '\\')) {
        hitSep = true
        break
      }
      if (isTokenStop(ch) || (!isWindows && ch === '\\')) {
        break
      }
      if (ch === ':' && (!isWindows || segEnd > prefixEnd + 1)) {
        const next = input[segEnd + 1]
        if (next === undefined || next === ' ' || next === '\t' || isLineBreak(next)) {
          break
        }
      }
      segEnd += 1
    }
    while (!hitSep && segEnd > prefixEnd && input[segEnd - 1] === '.') {
      segEnd -= 1
    }

    if (hitSep) {
      parts.push(input.slice(cursor, start), '~')
      cursor = segEnd
      HOME_PREFIX_RE.lastIndex = cursor
      match = HOME_PREFIX_RE.exec(input)
      continue
    }

    let spanEnd = segEnd
    let consumedContinuation = false
    while (spanEnd < input.length && (input[spanEnd] === ' ' || input[spanEnd] === '\t')) {
      let nextStart = spanEnd
      while (nextStart < input.length && (input[nextStart] === ' ' || input[nextStart] === '\t')) {
        nextStart += 1
      }
      if (
        nextStart >= input.length ||
        isLineBreak(input[nextStart]!) ||
        isAbsoluteRootStart(input, nextStart)
      ) {
        break
      }
      const nextEnd = scanTokenEnd(input, nextStart, isWindows)
      if (nextEnd <= nextStart) {
        break
      }
      const token = input.slice(nextStart, nextEnd)
      const lower = token.toLowerCase()
      if (!token.includes('/') && !token.includes('\\') && PROSE_STOPWORDS.has(lower)) {
        const bridgedEnd = findRelativePathContinuationAfterStopword(input, nextEnd, isWindows)
        if (bridgedEnd === -1) {
          break
        }
        spanEnd = bridgedEnd
        consumedContinuation = true
        continue
      }
      spanEnd = nextEnd
      consumedContinuation = true
    }

    parts.push(input.slice(cursor, start), consumedContinuation ? hiddenPlaceholder : '~')
    cursor = spanEnd
    HOME_PREFIX_RE.lastIndex = cursor
    match = HOME_PREFIX_RE.exec(input)
  }

  parts.push(input.slice(cursor))
  return parts.join('')
}
