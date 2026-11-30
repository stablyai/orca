const HOME_PREFIX_RE = /(?<![A-Za-z0-9._-])(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])/g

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
    if (isTokenStop(ch)) {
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
  // Trim trailing sentence period so `... /Users/alice.` preserves `.`.
  while (i > start && text[i - 1] === '.') {
    i -= 1
  }
  return i
}

/**
 * Linear-time home path scrubber (N7):
 * - Quoted paths (`"/Users/Jane Doe/repo"`) redact `<prefix><user>` to `~` (preserving `/repo`).
 * - Simple unquoted paths (`/Users/alice/.codex`, `/Users/alice while checking /etc/hosts`)
 *   redact `<prefix><user>` to `~` without swallowing following prose or sibling paths.
 * - Unquoted home paths with spaces (`/Users/Alice Smith/project`, `C:\Users\Alice Smith\project`)
 *   fail closed to `hiddenPlaceholder` across the space-containing path tokens so the suffix never leaks.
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
      // Quoted home path: scan until first path separator or matching quote on the same line.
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

    // Unquoted home path: scan first segment up to separator or token boundary.
    let segEnd = prefixEnd
    let hitSep = false
    while (segEnd < input.length) {
      const ch = input[segEnd]!
      if (ch === '/' || (isWindows && ch === '\\')) {
        hitSep = true
        break
      }
      if (isTokenStop(ch)) {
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
      // Unambiguous single-token username followed by `/` or `\`: replace `<prefix><user>` with `~`.
      parts.push(input.slice(cursor, start), '~')
      cursor = segEnd
      HOME_PREFIX_RE.lastIndex = cursor
      match = HOME_PREFIX_RE.exec(input)
      continue
    }

    // Check whether spaces after `<prefix><firstToken>` continue an unquoted path with spaces.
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
        break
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
