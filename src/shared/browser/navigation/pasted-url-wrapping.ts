// Marks a URL is copied with: quotes from JSON and code, <> and () from Markdown, curly quotes
// from prose.
const URL_WRAPPING_CLOSERS: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '`': '`',
  '<': '>',
  '(': ')',
  '[': ']',
  '“': '”',
  '‘': '’'
}
// A URL cannot hold a space, ", <, > or a backtick unescaped.
const EXPLICIT_HTTP_URL = /^https?:\/\/[^\s"<>`]+$/i
// Why: 'https://a.com','https://b.com' is two addresses; unwrapped, the first would open with the
// second in its path.
const SECOND_WRAPPED_URL = /['([\u201C\u2018]https?:\/\//i

/** Drops the quotes or brackets a URL was copied with. Only an explicit http(s) URL is unwrapped,
 *  so a quoted phrase stays an exact-phrase search. */
export function withoutPastedUrlWrapping(typed: string): string {
  const inner = typed.slice(1, -1)
  const wrapped =
    URL_WRAPPING_CLOSERS[typed.charAt(0)] === typed.at(-1) &&
    EXPLICIT_HTTP_URL.test(inner) &&
    !SECOND_WRAPPED_URL.test(inner)
  return wrapped ? inner : typed
}

// Both need a character after the host, so the next line can't extend the host name.
const SCHEME_ADDRESS_START = /^["'`<([\u201C\u2018]?[a-z][a-z\d+.-]*:\/\/[^\s/?#]*[/?#]/i
// A dotted or ported host: a.com/b, localhost:3000/c, [::1]:3000/c. Non-empty labels keep ./ and
// ../ paths out, and numeric ports keep search operators like site:a.com/b out.
const HOST_ADDRESS_START =
  /^(?:[^\s/?#.:\\"'`<>()[\]\u201C\u201D\u2018\u2019=,;{}|^]+(?:\.[^\s/?#.:\\"'`<>()[\]\u201C\u201D\u2018\u2019=,;{}|^]+)+\.?(?::\d+)?|[^\s/?#.:\\"'`<>()[\]\u201C\u201D\u2018\u2019=,;{}|^]+:\d+|\[[\da-f]*:[\da-f]*:[\da-f:.]*\](?::\d+)?)(?:[?#]|\/(?!\/))/i
// Broader boundary for later lines in a scheme-less paste so relative paths (../notes.md),
// ratios (2.5/3), or wrapped hosts on line 2 stay separate instead of fusing onto line 1.
const NEXT_HOST_OR_PATH =
  /^(?:[^\s/?#.:]*\.[^\s/?#:]*(?::\d+)?|[^\s/?#.:]+:\d+|\[[\da-f:.]+\](?::\d+)?)(?:[?#]|\/(?!\/))/i
// Two-part decimals without a port (2.5/3, 10.20/foo) are numbers, not hosts; 127.x loopback still opens.
const SHORT_DECIMAL_HOST = /^(?!127\.)\d+\.\d+(?:[?#]|\/(?!\/))/
const SCHEME_START = /^["'`<([\u201C\u2018]?[a-z][a-z\d+.-]*:\/\//i
// Broken right after the scheme, or after the host when the next line starts the path.
const SCHEME_ONLY = /^["'`<([\u201C\u2018]?[a-z][a-z\d+.-]*:\/\/$/i
const SCHEME_AND_HOST = /^["'`<([\u201C\u2018]?[a-z][a-z\d+.-]*:\/\/[^\s/?#]+$/i

function isHostAddressStart(line: string): boolean {
  return HOST_ADDRESS_START.test(line) && !SHORT_DECIMAL_HOST.test(line)
}

function hasValidWrapping(lines: readonly string[], hasScheme: boolean): boolean {
  const first = lines[0] ?? ''
  const last = lines.at(-1) ?? ''
  const opener = hasScheme ? first.charAt(0) : ''
  const closer = URL_WRAPPING_CLOSERS[opener]
  if (!closer) {
    return !lines.some((line) => /["<>`]/.test(line))
  }
  // Allow one trailing sentence/JSON punctuation mark after the closing wrapper (e.g. `"url",` or `<url>.`).
  const lastTrimmed = !last.endsWith(closer) && /[,.;]$/.test(last) ? last.slice(0, -1) : last
  if ((lines.length === 1 && lastTrimmed.length < 2) || !lastTrimmed.endsWith(closer)) {
    return false
  }
  if (opener === '(' || opener === '[') {
    let depth = 1
    for (let i = 0; i < lines.length; i++) {
      const line = i === lines.length - 1 ? lastTrimmed : (lines[i] ?? '')
      const start = i === 0 ? 1 : 0
      const end = i === lines.length - 1 ? line.length - 1 : line.length
      for (let j = start; j < end; j++) {
        const ch = line.charAt(j)
        if (ch === '"' || ch === '<' || ch === '>' || ch === '`') {
          return false
        }
        if (ch === opener) {
          depth++
        } else if (ch === closer && --depth === 0) {
          return false
        }
      }
    }
    return depth === 1
  }
  for (let i = 0; i < lines.length; i++) {
    const line = i === lines.length - 1 ? lastTrimmed : (lines[i] ?? '')
    const inner = line.slice(i === 0 ? 1 : 0, i === lines.length - 1 ? -1 : undefined)
    if (/["<>`]/.test(inner)) {
      return false
    }
    if (opener === "'") {
      if (i < lines.length - 1 && /'[,;.]?$/.test(inner)) {
        return false
      }
      if (i > 0 && line.startsWith("'")) {
        return false
      }
    } else if (inner.includes(closer)) {
      return false
    }
  }
  return true
}

/** Joins an address that was broken over lines where it was copied: the breaks go, with the indent around
 *  them. Explicit trailing spaces before a break, blank lines, relative paths, words, and address lists
 *  keep one space per break. */
export function withoutLineBreaks(pasted: string): string {
  const copied = pasted.split(/\r\n|\r|\n/)
  const trimmedLines = copied.map((line) => line.trim())
  const firstNonEmpty = trimmedLines.findIndex(Boolean)
  if (firstNonEmpty === -1) {
    return ''
  }
  let lastNonEmpty = trimmedLines.length - 1
  while (lastNonEmpty > firstNonEmpty && !trimmedLines[lastNonEmpty]) {
    lastNonEmpty--
  }
  const lines: string[] = []
  let hasExplicitBreak = false
  for (let i = firstNonEmpty; i <= lastNonEmpty; i++) {
    const line = copied[i] ?? ''
    const trimmed = trimmedLines[i] ?? ''
    if (!trimmed) {
      hasExplicitBreak = true
      continue
    }
    lines.push(trimmed)
    // Trailing whitespace before a line break marks an explicit word or folder boundary.
    if (i < lastNonEmpty && line.trimEnd().length !== line.length) {
      hasExplicitBreak = true
    }
  }
  const [first = '', ...rest] = lines
  const [second = ''] = rest
  const startsOnNextLine =
    SCHEME_ONLY.test(first) || (SCHEME_AND_HOST.test(first) && /^[/?#]/.test(second))
  const hasScheme = SCHEME_ADDRESS_START.test(startsOnNextLine ? first + second : first)
  // After a scheme, a line like ghi.jkl&next=/home is part of a token, not a second address.
  const startsNextAddress = (line: string): boolean =>
    SCHEME_START.test(line) || (!hasScheme && NEXT_HOST_OR_PATH.test(line))
  const isOneAddress =
    !hasExplicitBreak &&
    (hasScheme || isHostAddressStart(first)) &&
    hasValidWrapping(lines, hasScheme) &&
    !lines.some((line) => /\s/.test(line)) &&
    !rest.some(startsNextAddress)
  if (isOneAddress) {
    return lines.join('')
  }
  const start = copied[0] ?? ''
  const end = copied.at(-1) ?? ''
  const before = trimmedLines[0] ? start.slice(0, start.length - start.trimStart().length) : ''
  const after = trimmedLines.at(-1) ? end.slice(end.trimEnd().length) : ''
  return before + lines.join(' ') + after
}
