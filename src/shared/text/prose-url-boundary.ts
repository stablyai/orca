// Why not all non-ascii punctuation: titles keep `・`, `–` and `·` unencoded in a url
// (`/wiki/ジョン・スミス`), so only brackets, quotes, spaces and sentence marks end one.
// Escaped CJK sentence marks 、。，．！？：；｡､…‥— keep this module's chunk one-byte in V8.
const PROSE_URL_TERMINATOR_SOURCE = String.raw`(?![\0-\x7f])[\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Z}\u3001\u3002\uFF0C\uFF0E\uFF01\uFF1F\uFF1A\uFF1B\uFF61\uFF64\u2026\u2025\u2014]`

const NOT_PROSE_URL_TERMINATOR = `(?!${PROSE_URL_TERMINATOR_SOURCE})`

// Why no `!`: RFC 3986 allows it in a path, query or fragment (`/#!/route`); it is trimmed only as trailing punctuation.
/** Regex character-class source of the ascii characters that end an http url body. */
export const HTTP_URL_EXCLUDED_CHARS = String.raw`\s"'*(){}|\\^<>\x60`

// Why no lookbehind: the mobile terminal WebView bundles this, and WebKit before Safari 16.4 cannot parse it.
/** A bracketed IPv6 host after the scheme, e.g. `user@[::1]`; its `]` is not trailing punctuation. */
export const IPV6_HTTP_HOST_SOURCE = String.raw`(?:(?:${NOT_PROSE_URL_TERMINATOR}[^${HTTP_URL_EXCLUDED_CHARS}!\/?#\[\]])*@)?\[[\dA-Fa-f:.]+\]`

// Why no `](`: in `[https://a.com/x](https://a.com/y)` it starts a markdown link target, not a path `(...)`.
const PROSE_HTTP_URL_CHAR_SOURCE = String.raw`(?:(?!\]\()${NOT_PROSE_URL_TERMINATOR}[^${HTTP_URL_EXCLUDED_CHARS}])`
const PROSE_HTTP_URL_LAST_CHAR_SOURCE = String.raw`${NOT_PROSE_URL_TERMINATOR}[^\s"'*:,.!?{}|\\^~\[\]\x60()<>]`
const PROSE_HTTP_URL_PARENS_SOURCE = String.raw`\(${PROSE_HTTP_URL_CHAR_SOURCE}*\)`
const PROSE_HTTP_URL_HOST_CHAR_SOURCE = String.raw`(?:${NOT_PROSE_URL_TERMINATOR}[^${HTTP_URL_EXCLUDED_CHARS}!\/?#])`

// Why parens only after `/`, `?` or `#`: `https://a.com(note)` is a host and a remark, `/wiki/Foo_(bar)` a title.
const PROSE_HTTP_URL_BODY_SOURCE =
  String.raw`${PROSE_HTTP_URL_HOST_CHAR_SOURCE}*` +
  String.raw`(?:[\/?#](?:${PROSE_HTTP_URL_CHAR_SOURCE}|${PROSE_HTTP_URL_PARENS_SOURCE})*` +
  String.raw`(?:${PROSE_HTTP_URL_LAST_CHAR_SOURCE}|${PROSE_HTTP_URL_PARENS_SOURCE})` +
  String.raw`|${PROSE_HTTP_URL_LAST_CHAR_SOURCE})`

// Why: holds exactly where the body can match (`/` and `#` are last chars), so a bare `https://` never matches.
const PROSE_HTTP_URL_BODY_AHEAD_SOURCE =
  String.raw`(?=${PROSE_HTTP_URL_HOST_CHAR_SOURCE}*?(?:${PROSE_HTTP_URL_LAST_CHAR_SOURCE}` +
  String.raw`|\?${PROSE_HTTP_URL_CHAR_SOURCE}*?(?:${PROSE_HTTP_URL_LAST_CHAR_SOURCE}|${PROSE_HTTP_URL_PARENS_SOURCE})))`

/** xterm's default web-links url pattern, also ended by prose punctuation and keeping `(...)` in paths; needs the `u` flag. */
export const PROSE_HTTP_URL_SOURCE = String.raw`https?:\/\/(?:${IPV6_HTTP_HOST_SOURCE}|${PROSE_HTTP_URL_BODY_AHEAD_SOURCE})(?:${PROSE_HTTP_URL_BODY_SOURCE})?`

const PROSE_URL_TERMINATOR = new RegExp(PROSE_URL_TERMINATOR_SOURCE, 'u')
const PROSE_URL_END = new RegExp(String.raw`\s|${PROSE_URL_TERMINATOR_SOURCE}`, 'u')
const PROSE_URL_TERMINATOR_RUN = new RegExp(`((?:${PROSE_URL_TERMINATOR_SOURCE})+)`, 'u')
const GLUED_CLOSER_SOURCE = String.raw`\)(?=(?![\0-\x7f])\p{L})`
const GLUED_CLOSER = new RegExp(GLUED_CLOSER_SOURCE, 'u')
const PAREN_OR_SCHEME = new RegExp(String.raw`(${GLUED_CLOSER_SOURCE})|[()]|:\/\/`, 'gu')
// Why cut here: chat norms end a bare url before CJK prose (a hostname never mixes straight into
// CJK letters). Requiring ascii alnum before the letter keeps `wiki/中文` (slash first) and
// `]данные` (not CJK) whole.
const GLUED_CJK_BOUNDARY_SOURCE = String.raw`[0-9A-Za-z](?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])`
const GLUED_CJK_BOUNDARY = new RegExp(GLUED_CJK_BOUNDARY_SOURCE, 'gu')
const HAS_GLUED_CJK_BOUNDARY = new RegExp(GLUED_CJK_BOUNDARY_SOURCE, 'u')

function splitAtGluedCjk(text: string): string[] {
  if (!HAS_GLUED_CJK_BOUNDARY.test(text)) {
    return [text]
  }
  const pieces: string[] = []
  let start = 0
  for (const match of text.matchAll(GLUED_CJK_BOUNDARY)) {
    const cut = match.index + 1
    pieces.push(text.slice(start, cut))
    start = cut
  }
  pieces.push(text.slice(start))
  return pieces
}

export function isProseUrlTerminator(char: string): boolean {
  return PROSE_URL_TERMINATOR.test(char)
}

// Why count parens: `(https://x)대로` must end the url after its unbalanced `)`, while a title path
// like `/w/(여자)아이들` keeps its balanced `(...)`. Each autolinker then trims the trailing `)`.
/** The text cut after each url's first unbalanced `)` glued to a non-ascii letter; odd entries are empty. */
function cutAfterUnbalancedClosers(text: string): string[] {
  if (!GLUED_CLOSER.test(text)) {
    return [text]
  }
  const pieces: string[] = []
  let start = 0
  let depth = 0
  let urlEnded = false
  for (const match of text.matchAll(PAREN_OR_SCHEME)) {
    if (match[0] === '(') {
      depth++
    } else if (match[0] === '://') {
      depth = 0
      urlEnded = false
    } else if (depth > 0) {
      depth--
    } else if (match[1] && !urlEnded) {
      pieces.push(text.slice(start, match.index + 1), '')
      start = match.index + 1
      urlEnded = true
    }
  }
  pieces.push(text.slice(start))
  return pieces
}

/** Index of the first whitespace, terminator or cut after an unbalanced glued `)`, where a url starting the text ends, or -1. */
export function findProseUrlEnd(text: string): number {
  const end = text.search(PROSE_URL_END)
  const head = end === -1 ? text : text.slice(0, end)
  const [url, cut] = cutAfterUnbalancedClosers(head)
  if (cut === undefined) {
    const [beforeCjk] = splitAtGluedCjk(head)
    return beforeCjk !== undefined && beforeCjk.length < head.length ? beforeCjk.length : end
  }
  const [beforeCjk] = splitAtGluedCjk(url)
  return beforeCjk !== undefined && beforeCjk.length < url.length ? beforeCjk.length : url.length
}

/** The text cut around each run of terminators; odd entries are the runs, empty after an unbalanced `)`. */
export function splitAtProseUrlTerminators(text: string): string[] {
  return text
    .split(PROSE_URL_TERMINATOR_RUN)
    .flatMap((piece, index) =>
      index % 2 === 1 ? [piece] : cutAfterUnbalancedClosers(piece).flatMap(splitAtGluedCjk)
    )
}
