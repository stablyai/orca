// Why not all non-ascii punctuation: titles keep `・`, `–` and `·` unencoded in a url
// (`/wiki/ジョン・スミス`), so only brackets, quotes, spaces and sentence marks end one.
// Escaped CJK sentence marks 、。，．！？：；｡､…‥— keep this module's chunk one-byte in V8.
const PROSE_URL_TERMINATOR_SOURCE = String.raw`(?![\0-\x7f])[\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Z}\u3001\u3002\uFF0C\uFF0E\uFF01\uFF1F\uFF1A\uFF1B\uFF61\uFF64\u2026\u2025\u2014]`

const NOT_PROSE_URL_TERMINATOR = `(?!${PROSE_URL_TERMINATOR_SOURCE})`

// Korean and Japanese particles attach to a closing `)` or quote with no space (`(https://...)대로`),
// so the closer would stay inside the url. `]` is left out because it closes an IPv6 host.
const ASCII_CLOSER_BEFORE_NON_ASCII_SOURCE = String.raw`[)"'](?=${NOT_PROSE_URL_TERMINATOR}(?![\0-\x7f])\S)`

// Why no lookbehind: the mobile terminal WebView bundles this, and WebKit before Safari 16.4 cannot parse it.
/** A bracketed IPv6 host after the scheme, e.g. `user@[::1]`; its `]` is not trailing punctuation. */
export const IPV6_HTTP_HOST_SOURCE = String.raw`(?:(?:${NOT_PROSE_URL_TERMINATOR}[^\s"'!*(){}|\\^<>\x60\/?#\[\]])*@)?\[[\dA-Fa-f:.]+\]`

const PROSE_HTTP_URL_BODY_SOURCE =
  String.raw`(?:${NOT_PROSE_URL_TERMINATOR}[^\s"'!*(){}|\\^<>\x60])*` +
  String.raw`${NOT_PROSE_URL_TERMINATOR}[^\s"':,.!?{}|\\^~\[\]\x60()<>]`

/** xterm's default web-links url pattern, also ended by prose punctuation; needs the `u` flag. */
export const PROSE_HTTP_URL_SOURCE = String.raw`https?:\/\/(?:${IPV6_HTTP_HOST_SOURCE}(?:${PROSE_HTTP_URL_BODY_SOURCE})?|${PROSE_HTTP_URL_BODY_SOURCE})`

const PROSE_URL_TERMINATOR = new RegExp(PROSE_URL_TERMINATOR_SOURCE, 'u')
const PROSE_URL_END = new RegExp(
  String.raw`\s|${PROSE_URL_TERMINATOR_SOURCE}|${ASCII_CLOSER_BEFORE_NON_ASCII_SOURCE}`,
  'gu'
)
const PROSE_URL_BREAK = new RegExp(
  `${PROSE_URL_TERMINATOR_SOURCE}|${ASCII_CLOSER_BEFORE_NON_ASCII_SOURCE}`,
  'gu'
)
const URL_START = /https?:\/\/|www\./iy
const WHITESPACE = /\s/u

// A regex cannot count, so `/wiki/Foo_(bar)・baz` keeps its `)` only after counting the url's own parens.
// GFM keeps a url going to the next whitespace, so a nested `https://` does not restart the count.
// One forward pass, so long unbroken text stays linear.
function parensClosedInUrl(text: string): Set<number> {
  const closed = new Set<number>()
  let depth = 0
  let inUrl = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '(') {
      depth++
    } else if (char === ')') {
      if (depth > 0) {
        closed.add(i)
        depth--
      }
    } else if (WHITESPACE.test(char)) {
      depth = 0
      inUrl = false
    } else if (!inUrl && (char === 'h' || char === 'H' || char === 'w' || char === 'W')) {
      URL_START.lastIndex = i
      if (URL_START.test(text)) {
        depth = 0
        inUrl = true
      }
    }
  }
  return closed
}

export function isProseUrlTerminator(char: string): boolean {
  return PROSE_URL_TERMINATOR.test(char)
}

/** Index of the first whitespace or terminator, where a url starting the text ends, or -1. */
export function findProseUrlEnd(text: string): number {
  let closed: Set<number> | undefined
  PROSE_URL_END.lastIndex = 0
  for (let match = PROSE_URL_END.exec(text); match; match = PROSE_URL_END.exec(text)) {
    if (text[match.index] !== ')' || !(closed ??= parensClosedInUrl(text)).has(match.index)) {
      return match.index
    }
  }
  return -1
}

/** The text cut around each run of terminators; odd entries are the runs. */
export function splitAtProseUrlTerminators(text: string): string[] {
  const pieces: string[] = []
  let pieceStart = 0
  let runStart = -1
  let runEnd = -1
  let closed: Set<number> | undefined
  PROSE_URL_BREAK.lastIndex = 0
  for (let match = PROSE_URL_BREAK.exec(text); match; match = PROSE_URL_BREAK.exec(text)) {
    if (text[match.index] === ')' && (closed ??= parensClosedInUrl(text)).has(match.index)) {
      continue
    }
    if (match.index !== runEnd) {
      if (runStart >= 0) {
        pieces.push(text.slice(pieceStart, runStart), text.slice(runStart, runEnd))
        pieceStart = runEnd
      }
      runStart = match.index
    }
    runEnd = match.index + match[0].length
  }
  if (runStart >= 0) {
    pieces.push(text.slice(pieceStart, runStart), text.slice(runStart, runEnd))
    pieceStart = runEnd
  }
  pieces.push(text.slice(pieceStart))
  return pieces
}
