// Low-level CommonMark quote and line scanner for `/side` and `/btw` drafts, with prefix caching.

export type SideChatCommandMatch = {
  readonly token: string
  readonly tokenStart: number
  readonly tokenEnd: number
  readonly quoteStart: number
  readonly quoteEnd: number
}

type QuotePrefixCache = {
  readonly prefix: string
  readonly quoteStart: number
  readonly quoteEnd: number
  readonly sawBlankAfterQuote: boolean
}

const MAX_CACHED_DRAFT_LENGTH = 65_536
let lastDraft: string | undefined
let lastMatch: SideChatCommandMatch | null = null
let lastQuotePrefix: QuotePrefixCache | null = null

export function isLineBreakCode(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029
}

export function nextLineEnd(text: string, start: number): number {
  let cursor = start
  while (cursor < text.length && !isLineBreakCode(text.charCodeAt(cursor))) {
    cursor++
  }
  return cursor
}

export function afterLineBreak(text: string, lineEnd: number): number {
  if (lineEnd >= text.length) {
    return lineEnd
  }
  return text.charCodeAt(lineEnd) === 13 && text.charCodeAt(lineEnd + 1) === 10
    ? lineEnd + 2
    : lineEnd + 1
}

function isHorizontalWhitespaceCode(text: string, index: number, code: number): boolean {
  if (code === 32 || code === 9 || code === 11 || code === 12) {
    return true
  }
  return code > 127 && !isLineBreakCode(code) && /\s/.test(text[index])
}

export function isWhitespaceAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return isLineBreakCode(code) || isHorizontalWhitespaceCode(text, index, code)
}

export function hasValidQuoteIndent(text: string, start: number, end: number): boolean {
  if (end - start > 3) {
    return false
  }
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) !== 32) {
      return false
    }
  }
  return true
}

export function skipLeadingWhitespace(text: string): { index: number; lineStart: number } {
  let lineStart = 0
  let index = 0
  while (index < text.length) {
    const code = text.charCodeAt(index)
    if (isLineBreakCode(code)) {
      index = afterLineBreak(text, index)
      lineStart = index
      continue
    }
    if (isHorizontalWhitespaceCode(text, index, code)) {
      index++
      continue
    }
    break
  }
  return { index, lineStart }
}

export function matchSideCommandTokenAt(text: string, start: number): number {
  if (text.charCodeAt(start) !== 47) {
    return -1
  }
  const c1 = text.charCodeAt(start + 1) | 32
  let end = -1
  if (
    c1 === 98 &&
    (text.charCodeAt(start + 2) | 32) === 116 &&
    (text.charCodeAt(start + 3) | 32) === 119
  ) {
    end = start + 4
  } else if (
    c1 === 115 &&
    (text.charCodeAt(start + 2) | 32) === 105 &&
    (text.charCodeAt(start + 3) | 32) === 100 &&
    (text.charCodeAt(start + 4) | 32) === 101
  ) {
    end = start + 5
  }
  if (end === -1 || end > text.length) {
    return -1
  }
  return end === text.length || isWhitespaceAt(text, end) ? end : -1
}

export function matchExactTokenAt(text: string, start: number, token: string): boolean {
  if (!text.startsWith(token, start)) {
    return false
  }
  const end = start + token.length
  return end === text.length || isWhitespaceAt(text, end)
}

export function scanQuoteContinuation(
  draft: string,
  startLine: number,
  quoteStart: number,
  initialQuoteEnd: number,
  initialSawBlank: boolean
): {
  quoteStart: number
  quoteEnd: number
  sawBlankAfterQuote: boolean
  lineStart: number
  cmdStart: number
} {
  let lineStart = startLine
  let quoteEnd = initialQuoteEnd
  let sawBlankAfterQuote = initialSawBlank
  let cmdStart = -1
  while (lineStart < draft.length) {
    // Check CommonMark 0-3 space indent + `>` or blankness before scanning to line end.
    let cursor = lineStart
    let spaces = 0
    while (cursor < draft.length && spaces < 3 && draft.charCodeAt(cursor) === 32) {
      spaces++
      cursor++
    }
    if (cursor < draft.length && draft.charCodeAt(cursor) === 62) {
      quoteEnd = nextLineEnd(draft, cursor + 1)
      sawBlankAfterQuote = false
      lineStart = afterLineBreak(draft, quoteEnd)
      continue
    }
    let ws = cursor
    while (ws < draft.length) {
      const code = draft.charCodeAt(ws)
      if (isLineBreakCode(code) || !isHorizontalWhitespaceCode(draft, ws, code)) {
        break
      }
      ws++
    }
    if (ws === draft.length || isLineBreakCode(draft.charCodeAt(ws))) {
      sawBlankAfterQuote = true
      lineStart = afterLineBreak(draft, ws)
      continue
    }
    cmdStart = ws === cursor ? cursor : -1
    break
  }
  return { quoteStart, quoteEnd, sawBlankAfterQuote, lineStart, cmdStart }
}

function cacheQuotePrefix(
  draft: string,
  lineStart: number,
  quoteStart: number,
  quoteEnd: number,
  sawBlankAfterQuote: boolean
): void {
  if (
    lineStart <= 0 ||
    lineStart > MAX_CACHED_DRAFT_LENGTH ||
    quoteEnd === -1 ||
    !isLineBreakCode(draft.charCodeAt(lineStart - 1)) ||
    // Never cache a trailing bare CR, which could merge with a following LF into one CRLF.
    draft.charCodeAt(lineStart - 1) === 13
  ) {
    return
  }
  if (
    lastQuotePrefix !== null &&
    lastQuotePrefix.prefix.length === lineStart &&
    lastQuotePrefix.quoteStart === quoteStart &&
    lastQuotePrefix.quoteEnd === quoteEnd &&
    lastQuotePrefix.sawBlankAfterQuote === sawBlankAfterQuote &&
    draft.startsWith(lastQuotePrefix.prefix)
  ) {
    return
  }
  lastQuotePrefix = { prefix: draft.slice(0, lineStart), quoteStart, quoteEnd, sawBlankAfterQuote }
}

function matchFromQuoteScan(
  draft: string,
  scan: ReturnType<typeof scanQuoteContinuation>
): SideChatCommandMatch | null {
  if (!scan.sawBlankAfterQuote || scan.cmdStart === -1) {
    return null
  }
  const tokenEnd = matchSideCommandTokenAt(draft, scan.cmdStart)
  return tokenEnd === -1
    ? null
    : {
        token: draft.slice(scan.cmdStart, tokenEnd),
        tokenStart: scan.cmdStart,
        tokenEnd,
        quoteStart: scan.quoteStart,
        quoteEnd: scan.quoteEnd
      }
}

function matchSideChatCommandUncached(draft: string): SideChatCommandMatch | null {
  if (draft.length === 0) {
    return null
  }
  if (
    lastQuotePrefix !== null &&
    draft.length >= lastQuotePrefix.prefix.length &&
    draft.startsWith(lastQuotePrefix.prefix)
  ) {
    const scan = scanQuoteContinuation(
      draft,
      lastQuotePrefix.prefix.length,
      lastQuotePrefix.quoteStart,
      lastQuotePrefix.quoteEnd,
      lastQuotePrefix.sawBlankAfterQuote
    )
    if (scan.lineStart > lastQuotePrefix.prefix.length) {
      cacheQuotePrefix(
        draft,
        scan.lineStart,
        scan.quoteStart,
        scan.quoteEnd,
        scan.sawBlankAfterQuote
      )
    }
    return matchFromQuoteScan(draft, scan)
  }
  const { index, lineStart } = skipLeadingWhitespace(draft)
  if (index >= draft.length) {
    return null
  }
  const firstCode = draft.charCodeAt(index)
  if (firstCode === 47) {
    const tokenEnd = matchSideCommandTokenAt(draft, index)
    return tokenEnd === -1
      ? null
      : {
          token: draft.slice(index, tokenEnd),
          tokenStart: index,
          tokenEnd,
          quoteStart: -1,
          quoteEnd: -1
        }
  }
  if (firstCode !== 62 || !hasValidQuoteIndent(draft, lineStart, index)) {
    return null
  }
  const firstQuoteEnd = nextLineEnd(draft, index + 1)
  const scan = scanQuoteContinuation(
    draft,
    afterLineBreak(draft, firstQuoteEnd),
    lineStart,
    firstQuoteEnd,
    false
  )
  cacheQuotePrefix(draft, scan.lineStart, scan.quoteStart, scan.quoteEnd, scan.sawBlankAfterQuote)
  return matchFromQuoteScan(draft, scan)
}

export function matchSideChatCommand(draft: string): SideChatCommandMatch | null {
  if (draft === lastDraft) {
    return lastMatch
  }
  const matched = matchSideChatCommandUncached(draft)
  if (draft.length <= MAX_CACHED_DRAFT_LENGTH) {
    lastDraft = draft
    lastMatch = matched
  }
  return matched
}
