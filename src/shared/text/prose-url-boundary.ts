// Why not all non-ascii punctuation: titles keep `・`, `–` and `·` unencoded in a url
// (`/wiki/ジョン・スミス`), so only brackets, quotes, spaces and sentence marks end one.
// Escaped CJK sentence marks 、。，．！？：；｡､—…‥ keep this module's chunk one-byte in V8.
/** Character-class source of marks that end a url or file name in prose; `…` shortens a name. */
export const PROSE_BOUNDARY_CHARS = String.raw`\p{Ps}\p{Pe}\p{Pi}\p{Pf}\u3001\u3002\uFF0C\uFF0E\uFF01\uFF1F\uFF1A\uFF1B\uFF61\uFF64\u2014`
const PROSE_URL_TERMINATORS = String.raw`${PROSE_BOUNDARY_CHARS}\p{Z}\u2026\u2025`
const PROSE_URL_TERMINATOR_SOURCE = String.raw`(?![\0-\x7f])[${PROSE_URL_TERMINATORS}]`

// Escaped ،؛؟۔. Arabic titles hold these inside a url (`/wiki/الرياض،_نجد`), so like `,` they end one only when trailing.
const ARABIC_SENTENCE_MARKS = String.raw`\u060C\u061B\u061F\u06D4`
const TRAILING_ARABIC_MARK_SOURCE = String.raw`[${ARABIC_SENTENCE_MARKS}](?=[.,:;!?"'*_~)\]}${ARABIC_SENTENCE_MARKS}]{0,4}(?:\s|$|${PROSE_URL_TERMINATOR_SOURCE}))`
const ARABIC_SENTENCE_MARK = new RegExp(`[${ARABIC_SENTENCE_MARKS}]`)

const NOT_PROSE_URL_TERMINATOR = `(?!${PROSE_URL_TERMINATOR_SOURCE})`

// Why no `!`: RFC 3986 allows it in a path, query or fragment (`/#!/route`); it is trimmed only as trailing punctuation.
/** Regex character-class source of the ascii characters that end an http url body. */
export const HTTP_URL_EXCLUDED_CHARS = String.raw`\s"'*(){}|\\^<>\x60`

// Why no lookbehind: the mobile terminal WebView bundles this, and WebKit before Safari 16.4 cannot parse it.
/** A bracketed IPv6 host after the scheme, e.g. `user@[::1]`; its `]` is not trailing punctuation. */
export const IPV6_HTTP_HOST_SOURCE = String.raw`(?:(?:${NOT_PROSE_URL_TERMINATOR}[^${HTTP_URL_EXCLUDED_CHARS}!\/?#\[\]])*@)?\[[\dA-Fa-f:.]+\]`

// Why no `](`: in `[https://a.com/x](https://a.com/y)` it starts a markdown link target, not a path `(...)`.
const PROSE_HTTP_URL_CHAR_SOURCE = String.raw`(?:(?!\]\()${NOT_PROSE_URL_TERMINATOR}[^${HTTP_URL_EXCLUDED_CHARS}])`
const PROSE_HTTP_URL_LAST_CHAR_SOURCE = String.raw`${NOT_PROSE_URL_TERMINATOR}[^\s"'*:;,.!?{}|\\^~\[\]\x60()<>${ARABIC_SENTENCE_MARKS}]`
const PROSE_HTTP_URL_PARENS_SOURCE = String.raw`\(${PROSE_HTTP_URL_CHAR_SOURCE}*\)`
// A host never holds `,http://`: in `http://a:3000,http://b:5173` it starts the next url of a list.
const PROSE_HTTP_URL_HOST_CHAR_SOURCE = String.raw`(?:(?![,;]https?:\/\/)${NOT_PROSE_URL_TERMINATOR}[^${HTTP_URL_EXCLUDED_CHARS}!\/?#])`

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

const PROSE_URL_CUT_SOURCE = `${PROSE_URL_TERMINATOR_SOURCE}|${TRAILING_ARABIC_MARK_SOURCE}`
const PROSE_URL_TERMINATOR = new RegExp(PROSE_URL_TERMINATOR_SOURCE, 'u')
// In `/wiki/Foo_(ما_هذا؟)` a mark before the `)` is part of the title. With a `/`, the `(...)` can hold the next url.
const URL_TITLE_PARENS_SOURCE = String.raw`\([^\s/${PROSE_URL_TERMINATORS}]*\)`
const URL_TITLE_PARENS = new RegExp(URL_TITLE_PARENS_SOURCE, 'gu')
const URL_RUN = /(?:https?:\/\/|www\.)[^\s<>]*/gi
const PROSE_URL_END = new RegExp(
  String.raw`${URL_TITLE_PARENS_SOURCE}|\s|${PROSE_URL_CUT_SOURCE}`,
  'gu'
)
const PROSE_URL_TERMINATOR_RUN = new RegExp(`((?:${PROSE_URL_CUT_SOURCE})+)`, 'u')
const GLUED_CLOSER_SOURCE = String.raw`\)(?=(?![\0-\x7f])\p{L})`
const GLUED_CLOSER = new RegExp(GLUED_CLOSER_SOURCE, 'u')
// In order: a glued closer, a url given as a value (`?next=(https://`), a paren, a scheme, what ends a url.
const PAREN_OR_SCHEME = new RegExp(
  String.raw`(${GLUED_CLOSER_SOURCE})|=(\(*)https?:\/\/|[()]|:\/\/|[\s"'<>\x60]+`,
  'gu'
)

const CJK_LETTER_SOURCE = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`
const CJK_LETTER = new RegExp(CJK_LETTER_SOURCE, 'u')
const CJK_LETTER_START = new RegExp(`^${CJK_LETTER_SOURCE}`, 'u')
const CJK_BOUNDARY_OR_PAREN = new RegExp(`([A-Za-z0-9*])(?=${CJK_LETTER_SOURCE})|[()]`, 'gu')
const BOLD_BEFORE_CJK = new RegExp(String.raw`\*\*(?=${CJK_LETTER_SOURCE})`, 'u')
const URL_START_SOURCE = String.raw`(?:https?:\/\/|www\.(?=[\p{L}\p{N}-]+\.[\p{L}\p{N}]))`
const CJK_URL_START_SOURCE = String.raw`${CJK_LETTER_SOURCE}(\*{0,3}${URL_START_SOURCE})`
const CJK_URL_START = new RegExp(
  String.raw`${CJK_LETTER_SOURCE}((?:\*{0,3}|~~)${URL_START_SOURCE})`,
  'giu'
)
const PROSE_URL_END_OR_NEXT_START = new RegExp(
  String.raw`${URL_TITLE_PARENS_SOURCE}|\s|${PROSE_URL_CUT_SOURCE}|${CJK_URL_START_SOURCE}`,
  'giu'
)
// Only digits can follow a port (RFC 3986): CJK there is prose, or a password if an `@` follows.
const PORT_BEFORE_CJK_PROSE = new RegExp(
  String.raw`^[^\/?#\u0080-\u{10FFFF}]*:\d+(?=${CJK_LETTER_SOURCE})(?![^\/?#]*@)`,
  'u'
)

// `/2024年` can be a title, but an issue, PR, MR or commit id right under `owner/repo/` or `/-/` ends at its last digit.
// `/commits/` also takes a branch name (`/commits/2024年`), so there only a full id counts.
const REPOSITORY_ITEM_URL =
  /^[^/]+\/(?:[^/]+\/[^/]+\/|(?:[^/]+\/){2,}-\/)(?:(?:issues|pulls?|pull-requests|merge_requests|work_items)\/\d+|commit\/[\da-f]{7,40}|commits\/[\da-f]{40})/

export function isProseUrlTerminator(char: string): boolean {
  return PROSE_URL_TERMINATOR.test(char)
}

/** Index of the first terminator, or -1. */
export function findProseUrlTerminator(text: string): number {
  return text.search(PROSE_URL_TERMINATOR)
}

export function isArabicSentenceMark(char: string): boolean {
  return ARABIC_SENTENCE_MARK.test(char)
}

/** Whether an odd run of backslashes before the index escapes the character there. */
export function isBackslashEscaped(text: string, index: number): boolean {
  let runStart = index
  while (text[runStart - 1] === '\\') {
    runStart--
  }
  return (index - runStart) % 2 === 1
}

/** Where the text after each `~~` that opens a strike starts; in `~~old~~https://` the second one closes the first. */
function strikeOpenerEnds(text: string): Set<number> {
  const ends = new Set<number>()
  let isOpen = false
  for (const { 0: run, index } of text.matchAll(/~+/g)) {
    if (run.length !== 2 || isBackslashEscaped(text, index)) {
      continue
    }
    if (isOpen && /\S/.test(text[index - 1])) {
      isOpen = false
    } else if (/\S/.test(text[index + 2] ?? '')) {
      isOpen = true
      ends.add(index + 2)
    }
  }
  return ends
}

/** Where each `~~` after the url's start is; a longer or shorter run cannot pair with one. */
function strikeRuns(text: string, hostStart: number): number[] {
  return [...text.slice(hostStart).matchAll(/~+/g)]
    .filter(([run]) => run.length === 2)
    .map((run) => hostStart + run.index)
}

/** Where the `~~` that closes a struck url before CJK prose is, or -1. */
function strikeCloserIndex(text: string, hostStart: number): number {
  const runs = strikeRuns(text, hostStart)
  // One run is left over in `~~https://a.com/?q=好听~~中文版~~`, so it is text and the url is struck whole.
  if (runs.length % 2 === 0 && runs.includes(text.length - 2)) {
    return -1
  }
  return runs.find((run) => CJK_LETTER_START.test(text.slice(run + 2, run + 4))) ?? -1
}

// Bare URLs need a heuristic; explicit Markdown links retain their complete destination.
function cjkProseCutIndex(text: string, hostStart: number, struck: boolean): number {
  if (!CJK_LETTER.test(text)) {
    return -1
  }
  const port = PORT_BEFORE_CJK_PROSE.exec(text.slice(hostStart))
  if (port) {
    return hostStart + port[0].length
  }
  const body = text.slice(hostStart).split(/[?#]/, 1)[0]
  // `**` before a CJK letter is bold markup, even in a query; one `*` can be a search wildcard.
  const bold = text.search(BOLD_BEFORE_CJK)
  if (bold !== -1) {
    const cut = cjkProseCutIndex(text.slice(0, bold), hostStart, struck)
    return cut === -1 ? bold + 2 : cut
  }
  // Without a `~~` before the url, one inside is text: `?q=好听~~中文版`.
  const strike = struck ? strikeCloserIndex(text, hostStart) : -1
  if (strike !== -1) {
    const cut = cjkProseCutIndex(text.slice(0, strike), hostStart, false)
    return cut === -1 ? strike + 2 : cut
  }
  if (/[^?#]/.test(text.slice(hostStart + body.length))) {
    return -1
  }
  let end = body.length
  while (end > 0 && '.,;:!?)'.includes(body[end - 1])) {
    end--
  }
  const slash = body.lastIndexOf('/')
  const lastDot = body.lastIndexOf('.', end - 1)
  const lastAt = body.lastIndexOf('@')
  const repositoryItemEnd = REPOSITORY_ITEM_URL.exec(body)?.[0].length
  let depth = 0
  for (const match of body.matchAll(CJK_BOUNDARY_OR_PAREN)) {
    if (match[0] === '(') {
      depth++
    } else if (match[0] === ')') {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0) {
      // A following path segment, extension or DNS label establishes that CJK belongs to the URL.
      const boundary =
        slash === -1 && match[1] !== '*'
          ? lastDot > lastAt && match.index > lastDot
          : match.index > Math.max(slash, lastDot) &&
            (/[A-Za-z*]/.test(match[1]) || match.index + 1 === repositoryItemEnd)
      if (boundary) {
        return hostStart + match.index + 1
      }
    }
  }
  return -1
}

/** `openerEnds` holds where a `~~` opened a strike, counted from `textStart` characters before this text. */
function cutBeforeCjkProse(text: string, openerEnds: Set<number>, textStart = 0): string[] {
  if (!CJK_LETTER.test(text)) {
    return [text]
  }
  let start = 0
  const pieces: string[] = []
  const cutAt = (index: number): void => {
    pieces.push(text.slice(start, index), '')
    start = index
  }
  // Keep quoted query values whole; restart only after a confirmed CJK prose cut.
  for (const match of text.matchAll(
    /(https?:\/\/|www\.)[^\s<>"'`?#]+(?:[?#]+(?:(?:'(?=https?:\/\/|www\.)|[^\s<>"'`?#])[^\s<>"`]*)?)?/gi
  )) {
    let offset = 0
    let hostStart = match[1].length
    let struck = openerEnds.has(textStart + match.index)
    // Each url tries one `~~` start, so a long run of glued urls stays linear.
    let triesStruckStart = openerEnds.size > 0
    // After a confirmed prose cut, a URL prefix takes priority over an ambiguous DNS label.
    for (const next of match[0].matchAll(CJK_URL_START)) {
      const nextStruck = next[1].startsWith('~')
      if (nextStruck && !triesStruckStart) {
        continue
      }
      const nextStart = next.index + next[0].length - next[1].length
      const opens = !nextStruck || openerEnds.has(textStart + match.index + nextStart + 2)
      const cut = opens
        ? cjkProseCutIndex(match[0].slice(offset, nextStart), hostStart, struck)
        : -1
      if (cut === -1) {
        if (!nextStruck) {
          break
        }
        triesStruckStart = false
        continue
      }
      cutAt(match.index + offset + cut)
      cutAt(match.index + nextStart)
      offset = nextStart
      hostStart = next[1].length
      struck = nextStruck
      triesStruckStart = openerEnds.size > 0
    }
    const cut = cjkProseCutIndex(match[0].slice(offset), hostStart, struck)
    if (cut !== -1) {
      cutAt(match.index + offset + cut)
    }
  }
  return [...pieces, text.slice(start)]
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
  let inUrl = false
  let urlEnded = false
  for (const match of text.matchAll(PAREN_OR_SCHEME)) {
    if (match[0] === '(') {
      depth++
    } else if (match[2] !== undefined && inUrl) {
      depth += match[2].length
    } else if (match[0].endsWith('://')) {
      depth = 0
      inUrl = true
      urlEnded = false
    } else if (match[0] !== ')') {
      inUrl = false
    } else if (depth > 0) {
      depth--
    } else {
      inUrl = false
      if (match[1] && !urlEnded) {
        pieces.push(text.slice(start, match.index + 1), '')
        start = match.index + 1
        urlEnded = true
      }
    }
  }
  pieces.push(text.slice(start))
  return pieces
}

/** Where the first cut in text without terminators is, or -1. */
function firstCutIndex(text: string): number {
  const [beforeCloser, closerCut] = cutAfterUnbalancedClosers(text)
  const [url, cjkCut] = cutBeforeCjkProse(beforeCloser, strikeOpenerEnds(beforeCloser))
  return (cjkCut ?? closerCut) === undefined ? -1 : url.length
}

/** The first match in a url that is not a `(...)` of its title. */
function firstStop(url: string, stops: RegExp): RegExpExecArray | null {
  stops.lastIndex = 0
  let stop = stops.exec(url)
  while (stop?.[0].startsWith('(')) {
    stop = stops.exec(url)
  }
  return stop
}

/** Index of the first whitespace, terminator, unbalanced glued `)` or glued CJK prose, or -1. */
export function findProseUrlEnd(text: string): number {
  // Linkify asks this per url, so try up to the next glued url before cutting all the text after it.
  const stop = firstStop(text, PROSE_URL_END_OR_NEXT_START)
  if (stop?.[1]) {
    const cut = firstCutIndex(text.slice(0, stop.index + stop[0].length - stop[1].length))
    if (cut !== -1) {
      return cut
    }
  }
  const end = (stop?.[1] ? firstStop(text, PROSE_URL_END) : stop)?.index ?? -1
  const cut = firstCutIndex(end === -1 ? text : text.slice(0, end))
  return cut === -1 ? end : cut
}

/** The text, equally long, with `-` for each `(...)` of a url's title when the text has Arabic marks. */
function withoutUrlTitleParens(text: string): string {
  if (!ARABIC_SENTENCE_MARK.test(text)) {
    return text
  }
  return text.replace(URL_RUN, (url) =>
    url.replace(URL_TITLE_PARENS, (parens) => '-'.repeat(parens.length))
  )
}

/** The text cut around each run of terminators and glued CJK prose; odd entries are the runs, empty after a cut. */
export function splitAtProseUrlTerminators(text: string, endsAtStrike = true): string[] {
  const openerEnds = endsAtStrike ? strikeOpenerEnds(text) : new Set<number>()
  let partStart = 0
  const runs = withoutUrlTitleParens(text).split(PROSE_URL_TERMINATOR_RUN)
  return runs.flatMap((masked, index) => {
    const piece = text.slice(partStart, partStart + masked.length)
    if (index % 2 === 1) {
      partStart += piece.length
      return [piece]
    }
    return cutAfterUnbalancedClosers(piece).flatMap((part, partIndex) => {
      const pieces = partIndex % 2 === 1 ? [part] : cutBeforeCjkProse(part, openerEnds, partStart)
      partStart += part.length
      return pieces
    })
  })
}
