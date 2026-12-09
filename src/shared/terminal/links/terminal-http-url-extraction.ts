import { TERMINAL_HTTP_URL_MAX_LENGTH } from './terminal-http-link-limits'
import {
  IPV6_HTTP_HOST_SOURCE,
  isProseUrlTerminator,
  PROSE_HTTP_URL_SOURCE
} from '../../text/prose-url-boundary'

const IPV6_HTTP_AUTHORITY = new RegExp(String.raw`^https?:\/\/${IPV6_HTTP_HOST_SOURCE}`, 'iu')

type ParsedTerminalHttpLink = {
  url: string
  startIndex: number
  endIndex: number
}

export function extractTerminalHttpLinks(lineText: string): ParsedTerminalHttpLink[] {
  const links: ParsedTerminalHttpLink[] = []
  for (const candidate of iterateTerminalHttpUrlCandidates(lineText)) {
    let parsed: URL
    try {
      parsed = new URL(candidate.url)
    } catch {
      continue
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      continue
    }
    links.push({
      url: parsed.toString(),
      startIndex: candidate.startIndex,
      endIndex: candidate.endIndex
    })
  }
  return links
}

function* iterateTerminalHttpUrlCandidates(
  lineText: string
): Generator<{ url: string; startIndex: number; endIndex: number }> {
  let searchStart = 0
  while (searchStart < lineText.length) {
    const startIndex = findNextHttpSchemeIndex(lineText, searchStart)
    if (startIndex === -1) {
      return
    }

    if (!hasHttpUrlWordBoundary(lineText, startIndex)) {
      searchStart = startIndex + 1
      continue
    }

    const rawEndIndex = findHttpUrlCandidateEnd(lineText, startIndex)
    const endIndex = trimHttpUrlTrailingPunctuation(lineText, startIndex, rawEndIndex)
    searchStart = Math.max(rawEndIndex, startIndex + 1)
    if (endIndex <= startIndex || rawEndIndex - startIndex > TERMINAL_HTTP_URL_MAX_LENGTH) {
      continue
    }

    yield {
      url: lineText.slice(startIndex, endIndex),
      startIndex,
      endIndex
    }
  }
}

function findNextHttpSchemeIndex(lineText: string, searchStart: number): number {
  const relativeIndex = lineText.slice(searchStart).search(/https?:\/\//i)
  return relativeIndex === -1 ? -1 : searchStart + relativeIndex
}

function hasHttpUrlWordBoundary(lineText: string, startIndex: number): boolean {
  return startIndex === 0 || !isAsciiWordCode(lineText.charCodeAt(startIndex - 1))
}

function findHttpUrlCandidateEnd(lineText: string, startIndex: number): number {
  const scanEnd = Math.min(lineText.length, startIndex + TERMINAL_HTTP_URL_MAX_LENGTH + 1)
  let pathStarted = false
  for (let index = startIndex; index < scanEnd; index += 1) {
    const code = lineText.charCodeAt(index)
    if (!isHttpUrlBodyTerminator(code)) {
      continue
    }
    // Why stop at `](`: in `[https://a.com/x](https://a.com/y)` it starts a markdown link target.
    if (code !== 0x28 || lineText.charCodeAt(index - 1) === 0x5d) {
      return index
    }
    pathStarted ||= hasHttpUrlPath(lineText, startIndex, index)
    const closeIndex = pathStarted ? findClosingParen(lineText, index, scanEnd) : -1
    if (closeIndex === -1) {
      return index
    }
    index = closeIndex
  }
  return scanEnd
}

// Why only checked at a `(`: a per-character path check slowed the scan of every url.
/** Whether a `/`, `?` or `#` after the scheme comes before endIndex. */
function hasHttpUrlPath(lineText: string, startIndex: number, endIndex: number): boolean {
  for (let index = lineText.indexOf('://', startIndex) + 3; index < endIndex; index += 1) {
    const code = lineText.charCodeAt(index)
    if (code === 0x2f || code === 0x3f || code === 0x23) {
      return true
    }
  }
  return false
}

/** The `)` that closes the `(` at openIndex with only url characters between them, or -1. */
function findClosingParen(lineText: string, openIndex: number, scanEnd: number): number {
  for (let index = openIndex + 1; index < scanEnd; index += 1) {
    const code = lineText.charCodeAt(index)
    if (isHttpUrlBodyTerminator(code)) {
      return code === 0x29 ? index : -1
    }
  }
  return -1
}

function trimHttpUrlTrailingPunctuation(
  lineText: string,
  startIndex: number,
  rawEndIndex: number
): number {
  const minEndIndex =
    startIndex +
    (IPV6_HTTP_AUTHORITY.exec(lineText.slice(startIndex, rawEndIndex))?.[0].length ?? 0)
  let endIndex = rawEndIndex
  while (
    endIndex > minEndIndex &&
    isHttpUrlTrailingPunctuation(lineText.charCodeAt(endIndex - 1)) &&
    !closesPathBracket(lineText, minEndIndex, endIndex - 1)
  ) {
    endIndex -= 1
  }
  return endIndex
}

// Why: route folders such as Next.js `app/blog/[slug]` end a path with a balanced `[...]`.
/** Whether the `]` at closeIndex closes a `[` opened after startIndex, counting nested `[[...]]`. */
function closesPathBracket(lineText: string, startIndex: number, closeIndex: number): boolean {
  if (lineText.charCodeAt(closeIndex) !== 0x5d) {
    return false
  }
  let depth = 0
  for (let index = startIndex; index < closeIndex; index += 1) {
    const code = lineText.charCodeAt(index)
    if (code === 0x5b) {
      depth += 1
    } else if (code === 0x5d && depth > 0) {
      depth -= 1
    }
  }
  return depth > 0
}

function isHttpUrlBodyTerminator(code: number): boolean {
  return (
    (code > 0x7f && isProseUrlTerminator(String.fromCharCode(code))) ||
    isAsciiWhitespace(code) ||
    code === 0x22 ||
    code === 0x27 ||
    code === 0x21 ||
    code === 0x2a ||
    code === 0x28 ||
    code === 0x29 ||
    code === 0x7b ||
    code === 0x7d ||
    code === 0x7c ||
    code === 0x5c ||
    code === 0x5e ||
    code === 0x3c ||
    code === 0x3e ||
    code === 0x60
  )
}

function isHttpUrlTrailingPunctuation(code: number): boolean {
  return (
    isAsciiWhitespace(code) ||
    code === 0x22 ||
    code === 0x27 ||
    code === 0x3a ||
    code === 0x2c ||
    code === 0x2e ||
    code === 0x21 ||
    code === 0x3f ||
    code === 0x7b ||
    code === 0x7d ||
    code === 0x7c ||
    code === 0x5c ||
    code === 0x5e ||
    code === 0x7e ||
    code === 0x5b ||
    code === 0x5d ||
    code === 0x3c ||
    code === 0x3e ||
    code === 0x60
  )
}

export const TERMINAL_HTTP_URL_REGEX = new RegExp(PROSE_HTTP_URL_SOURCE, 'iu')

function isAsciiWhitespace(code: number): boolean {
  return code === 9 || code === 10 || code === 11 || code === 12 || code === 13 || code === 32
}

function isAsciiWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    code === 95 ||
    (code >= 97 && code <= 122)
  )
}
