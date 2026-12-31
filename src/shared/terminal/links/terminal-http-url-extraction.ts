import { TERMINAL_HTTP_URL_MAX_LENGTH } from './terminal-http-link-limits'
import {
  findProseUrlEnd,
  HTTP_URL_EXCLUDED_CHARS,
  IPV6_HTTP_HOST_SOURCE,
  isArabicSentenceMark,
  isProseUrlTerminator,
  PROSE_HTTP_URL_SOURCE,
  splitAtProseUrlTerminators
} from '../../text/prose-url-boundary'

const IPV6_HTTP_AUTHORITY = new RegExp(String.raw`^https?:\/\/${IPV6_HTTP_HOST_SOURCE}`, 'iu')
const UNDERSCORE_EMPHASIS_OPENER = /(?:^|[^\p{L}\p{N}_])(_{1,3})$/u
const QUOTE_OR_ANGLE_OPENER = /^["'`<>]$/
/** The opener and the character after the url; a quoted url can also end at an escape (`\"`, `\n`). */
const URL_DELIMITER_PAIR = /^(?:<>|><|(["'`])(?:\1|\\))$/
/** The `)` of a markdown link target, or the title before it. */
const MARKDOWN_TARGET_END = /^(?:\)|\s+["'(])/
const HTTP_SCHEME = /https?:\/\//iy
const HTTP_URL_EXCLUDED_CHAR_PATTERN = new RegExp(`[${HTTP_URL_EXCLUDED_CHARS}]`)
// Why a table built from the shared exclusion set: the scan checks every url character.
const ASCII_HTTP_URL_BODY_TERMINATORS = Uint8Array.from({ length: 0x80 }, (_, code) =>
  HTTP_URL_EXCLUDED_CHAR_PATTERN.test(String.fromCharCode(code)) ? 1 : 0
)

type ParsedTerminalHttpLink = {
  url: string
  startIndex: number
  endIndex: number
  /** The text reads as a url with glued prose, so the web-links addon's link for it is dropped. */
  addonLinkDropped: boolean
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
    links.push({ ...candidate, url: parsed.toString() })
  }
  return links
}

function* iterateTerminalHttpUrlCandidates(lineText: string): Generator<ParsedTerminalHttpLink> {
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
    const addonEndIndex = trimHttpUrlTrailingPunctuation(lineText, startIndex, rawEndIndex)
    const text = lineText.slice(
      startIndex,
      trimUnderscoreEmphasisCloser(lineText, startIndex, addonEndIndex)
    )
    // Why test first: only non-ASCII text can hold CJK prose, and splitting is the slower check.
    const proseCut = /[^ -~]/.test(text) ? splitAtProseUrlTerminators(text) : [text]
    const pieces = isDelimitedHttpUrl(lineText, startIndex, rawEndIndex) ? [text] : proseCut
    // Why the second check: the addon's link keeps an emphasis closer, and the guard judges the link with it.
    const addonLinkDropped =
      proseCut.length > 1 ||
      (startIndex + text.length < addonEndIndex &&
        findProseUrlEnd(lineText.slice(startIndex, addonEndIndex)) !== -1)
    let pieceEnd = startIndex
    for (const piece of pieces) {
      const pieceStart = pieceEnd
      pieceEnd += piece.length
      const endIndex = trimHttpUrlTrailingPunctuation(lineText, pieceStart, pieceEnd)
      if (/^https?:/i.test(piece) && endIndex - pieceStart <= TERMINAL_HTTP_URL_MAX_LENGTH) {
        yield {
          url: lineText.slice(pieceStart, endIndex),
          startIndex: pieceStart,
          endIndex,
          addonLinkDropped
        }
      }
    }
  }
}

/** Whether a markdown link, `<url>`, element text (`>url<`), quotes or backticks mark where the url ends, so CJK in it is never glued prose. */
function isDelimitedHttpUrl(lineText: string, startIndex: number, endIndex: number): boolean {
  const opener = readHttpUrlOpener(lineText, startIndex)
  if (opener === '](') {
    return MARKDOWN_TARGET_END.test(lineText.slice(endIndex, endIndex + 8))
  }
  return URL_DELIMITER_PAIR.test(opener + lineText.charAt(endIndex))
}

function findNextHttpSchemeIndex(lineText: string, searchStart: number): number {
  const relativeIndex = lineText.slice(searchStart).search(/https?:\/\//i)
  return relativeIndex === -1 ? -1 : searchStart + relativeIndex
}

function startsHttpScheme(lineText: string, index: number): boolean {
  HTTP_SCHEME.lastIndex = index
  return HTTP_SCHEME.test(lineText)
}

export function hasHttpUrlWordBoundary(lineText: string, startIndex: number): boolean {
  return (
    startIndex === 0 ||
    !isAsciiWordCode(lineText.charCodeAt(startIndex - 1)) ||
    readUnderscoreEmphasisOpener(lineText, startIndex) !== ''
  )
}

/** The `_`, `__` or `___` right before a url, unless it belongs to a word (`snake_https://`). */
export function readUnderscoreEmphasisOpener(lineText: string, startIndex: number): string {
  if (lineText.charCodeAt(startIndex - 1) !== 0x5f) {
    return ''
  }
  // Five units: three underscores and the character before them, which may be a surrogate pair.
  const before = lineText.slice(Math.max(0, startIndex - 5), startIndex)
  return UNDERSCORE_EMPHASIS_OPENER.exec(before)?.[1] ?? ''
}

/** The `](`, `<`, `>`, quote, backtick or underscore emphasis right before a url, which helps decide where the url ends. */
export function readHttpUrlOpener(lineText: string, startIndex: number): string {
  const before = lineText.charAt(startIndex - 1)
  if (QUOTE_OR_ANGLE_OPENER.test(before)) {
    return before
  }
  return lineText.slice(Math.max(0, startIndex - 2), startIndex) === ']('
    ? ']('
    : readUnderscoreEmphasisOpener(lineText, startIndex)
}

function trimUnderscoreEmphasisCloser(
  lineText: string,
  startIndex: number,
  endIndex: number
): number {
  const opener = readUnderscoreEmphasisOpener(lineText, startIndex)
  return opener && lineText.slice(startIndex, endIndex).endsWith(opener)
    ? trimHttpUrlTrailingPunctuation(lineText, startIndex, endIndex - opener.length)
    : endIndex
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
      if (
        (code === 0x2c || code === 0x3b) &&
        startsHttpScheme(lineText, index + 1) &&
        !hasHttpUrlPath(lineText, startIndex, index)
      ) {
        return index
      }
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

// Why only checked at a `(`, `!` or list separator: a per-character path check slowed the scan of every url.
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
    code === 0x60 ||
    (code > 0x7f && isArabicSentenceMark(String.fromCharCode(code)))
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
