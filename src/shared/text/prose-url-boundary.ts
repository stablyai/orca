// Why not all non-ascii punctuation: titles keep `・`, `–` and `·` unencoded in a url
// (`/wiki/ジョン・スミス`), so only brackets, quotes, spaces and sentence marks end one.
// Escaped CJK sentence marks 、。，．！？：；｡､…‥— keep this module's chunk one-byte in V8.
const PROSE_URL_TERMINATOR_SOURCE = String.raw`(?![\0-\x7f])[\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Z}、。，．！？：；｡､…‥—]`

const NOT_PROSE_URL_TERMINATOR = `(?!${PROSE_URL_TERMINATOR_SOURCE})`

// Why no lookbehind: the mobile terminal WebView bundles this, and WebKit before Safari 16.4 cannot parse it.
/** A bracketed IPv6 host after the scheme, e.g. `user@[::1]`; its `]` is not trailing punctuation. */
export const IPV6_HTTP_HOST_SOURCE = String.raw`(?:(?:${NOT_PROSE_URL_TERMINATOR}[^\s"'!*(){}|\\^<>\x60\/?#\[\]])*@)?\[[\dA-Fa-f:.]+\]`

const PROSE_HTTP_URL_BODY_SOURCE =
  String.raw`(?:${NOT_PROSE_URL_TERMINATOR}[^\s"'!*(){}|\\^<>\x60])*` +
  String.raw`${NOT_PROSE_URL_TERMINATOR}[^\s"':,.!?{}|\\^~\[\]\x60()<>]`

/** xterm's default web-links url pattern, also ended by prose punctuation; needs the `u` flag. */
export const PROSE_HTTP_URL_SOURCE = String.raw`https?:\/\/(?:${IPV6_HTTP_HOST_SOURCE}(?:${PROSE_HTTP_URL_BODY_SOURCE})?|${PROSE_HTTP_URL_BODY_SOURCE})`

const PROSE_URL_TERMINATOR = new RegExp(PROSE_URL_TERMINATOR_SOURCE, 'u')
const WHITESPACE = /\s/u
// `https://` is 8 characters; a completed scheme ends the text read so far at most this long.
const SCHEME_AT_END = /https?:\/\/$/u
const SCHEME_LENGTH = 8
// `・`, `–` and `·` continue a url title (`/wiki/ジョン・スミス`), so they never end url prose.
const URL_TITLE_CONTINUERS = '・–·'

export function isProseUrlTerminator(char: string): boolean {
  return PROSE_URL_TERMINATOR.test(char)
}

/** The paren state of a url read left to right, so one pass answers every boundary question. */
type ProseUrlScan = {
  /** `(` opened inside the url and not yet closed; parens before the scheme do not count. */
  depth: number
  /** Whether the scheme has been read, after which parens before it must not count. */
  inScheme: boolean
  /** Whether the previous character was a `)` that closed a `(` the url itself opened. */
  closedInternalParen: boolean
}

function createProseUrlScan(): ProseUrlScan {
  return { depth: 0, inScheme: false, closedInternalParen: false }
}

function isNonAscii(char: string | undefined): boolean {
  return char !== undefined && char.charCodeAt(0) > 0x7f
}

// Why: GFM trims a balanced `)` only when it ends the autolink literal, so `(https://x)대로` keeps the
// `)` and the particle with it. An ascii `)` before non-ascii text ends prose there — before the `)`
// when it closes nothing, after it when it closes a `(` the url opened (`/wiki/Foo_(bar)대로`).
/** Whether this index is where the url read so far ends, given the parens seen before it. */
function endsProseUrl(text: string, index: number, scan: ProseUrlScan): boolean {
  const char = text[index]
  if (isProseUrlTerminator(char)) {
    return true
  }
  if (char === ')') {
    return isNonAscii(text[index + 1]) && scan.depth === 0
  }
  return isNonAscii(char) && !URL_TITLE_CONTINUERS.includes(char) && scan.closedInternalParen
}

/** Reads `text[index]` into `scan` so the check at the next index sees the parens up to and including it. */
function advanceProseUrlScan(
  text: string,
  index: number,
  scan: ProseUrlScan,
  segmentStart: number
): void {
  const char = text[index]
  const closed = char === ')' && scan.depth > 0
  scan.depth += char === '(' ? 1 : closed ? -1 : 0
  scan.closedInternalParen = closed
  // A scheme in the segment makes the parens before it prose, not url; the first one restarts the count.
  if (!scan.inScheme && SCHEME_AT_END.test(text.slice(Math.max(segmentStart, index - SCHEME_LENGTH + 1), index + 1))) {
    scan.inScheme = true
    scan.depth = 0
  }
}

/** Index of the first whitespace or terminator, where a url starting the text ends, or -1. */
export function findProseUrlEnd(text: string): number {
  const scan = createProseUrlScan()
  for (let index = 0; index < text.length; index += 1) {
    if (WHITESPACE.test(text[index]) || endsProseUrl(text, index, scan)) {
      return index
    }
    advanceProseUrlScan(text, index, scan, 0)
  }
  return -1
}

/** The text cut around each run of terminators; odd entries are the runs. */
export function splitAtProseUrlTerminators(text: string): string[] {
  const pieces: string[] = []
  let pieceStart = 0
  let index = 0
  let scan = createProseUrlScan()
  while (index < text.length) {
    if (!endsProseUrl(text, index, scan)) {
      advanceProseUrlScan(text, index, scan, pieceStart)
      index += 1
      continue
    }
    // A run extends while each next character ends the url too, judged against the parens before it.
    let runEnd = index
    const runScan = { ...scan }
    while (runEnd < text.length && endsProseUrl(text, runEnd, runScan)) {
      advanceProseUrlScan(text, runEnd, runScan, pieceStart)
      runEnd += 1
    }
    pieces.push(text.slice(pieceStart, index), text.slice(index, runEnd))
    pieceStart = runEnd
    index = runEnd
    scan = createProseUrlScan()
  }
  pieces.push(text.slice(pieceStart))
  return pieces
}
