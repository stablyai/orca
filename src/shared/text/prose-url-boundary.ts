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
const SCHEME = /https?:\/\//u

export function isProseUrlTerminator(char: string): boolean {
  return PROSE_URL_TERMINATOR.test(char)
}

// Why: GFM trims a balanced `)` only when it ends the autolink literal, so `(https://x)대로` keeps the
// `)` and the particle with it. An ascii `)` before non-ascii text ends prose there — before the `)`
// when it closes nothing, after it when it closes a `(` the url opened (`/wiki/Foo_(bar)대로`).
function closesUrlParen(text: string, index: number, segmentStart: number): boolean {
  const segment = text.slice(segmentStart, index)
  const scheme = segment.search(SCHEME)
  let depth = 0
  for (const char of scheme === -1 ? segment : segment.slice(scheme)) {
    if (char === '(') {
      depth += 1
    } else if (char === ')' && depth > 0) {
      depth -= 1
    }
  }
  return depth > 0
}

function isNonAscii(char: string | undefined): boolean {
  return char !== undefined && char.charCodeAt(0) > 0x7f
}

/** Whether this index is where the url written since `segmentStart` ends. */
function endsProseUrl(text: string, index: number, segmentStart: number): boolean {
  const char = text[index]
  if (isProseUrlTerminator(char)) {
    return true
  }
  if (!isNonAscii(text[index + 1])) {
    return false
  }
  if (char === ')') {
    return !closesUrlParen(text, index, segmentStart)
  }
  return index > segmentStart && text[index - 1] === ')' && closesUrlParen(text, index - 1, segmentStart)
}

/** Index of the first whitespace or terminator, where a url starting the text ends, or -1. */
export function findProseUrlEnd(text: string): number {
  for (let index = 0; index < text.length; index += 1) {
    if (WHITESPACE.test(text[index]) || endsProseUrl(text, index, 0)) {
      return index
    }
  }
  return -1
}

/** The text cut around each run of terminators; odd entries are the runs. */
export function splitAtProseUrlTerminators(text: string): string[] {
  const pieces: string[] = []
  let pieceStart = 0
  let index = 0
  while (index < text.length) {
    if (!endsProseUrl(text, index, pieceStart)) {
      index += 1
      continue
    }
    let runEnd = index + 1
    while (runEnd < text.length && endsProseUrl(text, runEnd, pieceStart)) {
      runEnd += 1
    }
    pieces.push(text.slice(pieceStart, index), text.slice(index, runEnd))
    pieceStart = runEnd
    index = runEnd
  }
  pieces.push(text.slice(pieceStart))
  return pieces
}
