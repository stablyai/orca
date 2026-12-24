import { TERMINAL_HTTP_URL_MAX_LENGTH } from './terminal-http-link-limits'
import {
  findProseUrlEnd,
  HTTP_URL_EXCLUDED_CHARS,
  IPV6_HTTP_HOST_SOURCE,
  isProseUrlTerminator,
  PROSE_HTTP_URL_SOURCE
} from '../../text/prose-url-boundary'

const IPV6_HTTP_AUTHORITY = new RegExp(String.raw`^https?:\/\/${IPV6_HTTP_HOST_SOURCE}`, 'iu')
const HTTP_URL_EXCLUDED_CHAR_PATTERN = new RegExp(`[${HTTP_URL_EXCLUDED_CHARS}]`)
// Why a table built from the shared exclusion set: the scan checks every url character.
const ASCII_HTTP_URL_BODY_TERMINATORS = Uint8Array.from({ length: 0x80 }, (_, code) =>
  HTTP_URL_EXCLUDED_CHAR_PATTERN.test(String.fromCharCode(code)) ? 1 : 0
)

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
    searchStart = Math.max(rawEndIndex, startIndex + 1)
    // Why: punctuation at the scan limit is either trimmed prose or inside an overlength url.
    if (
      rawEndIndex - startIndex > TERMINAL_HTTP_URL_MAX_LENGTH &&
      !isDefiniteHttpUrlEnd(lineText, rawEndIndex)
    ) {
      continue
    }
    let endIndex = trimHttpUrlTrailingPunctuation(lineText, startIndex, rawEndIndex)
    // Why: CJK prose has no spaces, so glued text after a url (e.g. /dashboard页面, or a
    // second url after 和) is part of the sentence, not the url; the chat rule cuts it off.
    const proseEnd = findProseUrlEnd(lineText.slice(startIndex, rawEndIndex))
    if (proseEnd !== -1) {
      endIndex = Math.min(endIndex, startIndex + proseEnd)
    }
    if (endIndex <= startIndex || endIndex - startIndex > TERMINAL_HTTP_URL_MAX_LENGTH) {
      continue
    }
    // Why: a second url glued after CJK prose starts before rawEndIndex; rescan from the cut.
    searchStart = Math.max(endIndex, startIndex + 1)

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
    if (code === 0x21) {
      pathStarted ||= hasHttpUrlPath(lineText, startIndex, index)
      if (!pathStarted) {
        return index
      }
      continue
    }
    if (!isHttpUrlBodyTerminator(code)) {
      continue
    }
    if (endsHttpUrlAtTerminator(lineText, index, code)) {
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

// Why skip the trailing punctuation run: in `<url>!!` the scan stops inside the `!!`, which trimming removes.
function isDefiniteHttpUrlEnd(lineText: string, scanEndIndex: number): boolean {
  let index = scanEndIndex
  while (
    index < lineText.length &&
    isScannedHttpUrlTrailingPunctuation(lineText.charCodeAt(index))
  ) {
    index += 1
  }
  const code = lineText.charCodeAt(index)
  return (
    index === lineText.length ||
    (isHttpUrlBodyTerminator(code) && endsHttpUrlAtTerminator(lineText, index, code))
  )
}

/**
 * Whether the body terminator at index ends the url rather than opening a `(...)` group.
 * A `](` ends it: in `[https://a.com/x](https://a.com/y)` it starts a markdown link target.
 */
function endsHttpUrlAtTerminator(lineText: string, index: number, code: number): boolean {
  return code !== 0x28 || lineText.charCodeAt(index - 1) === 0x5d
}

// Why only checked at a `(` or `!`: a per-character path check slowed the scan of every url.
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
    isHttpUrlTrailingPunctuation(lineText.charCodeAt(endIndex - 1))
  ) {
    endIndex -= 1
  }
  return endIndex
}

function isHttpUrlBodyTerminator(code: number): boolean {
  return code > 0x7f
    ? isProseUrlTerminator(String.fromCharCode(code))
    : ASCII_HTTP_URL_BODY_TERMINATORS[code] === 1
}

/** Trailing punctuation that the scan reads as part of the url body, such as `.` or `!`. */
function isScannedHttpUrlTrailingPunctuation(code: number): boolean {
  return !isHttpUrlBodyTerminator(code) && isHttpUrlTrailingPunctuation(code)
}

function isHttpUrlTrailingPunctuation(code: number): boolean {
  return (
    isAsciiWhitespace(code) ||
    code === 0x22 ||
    code === 0x27 ||
    code === 0x3a ||
    code === 0x3b ||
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
