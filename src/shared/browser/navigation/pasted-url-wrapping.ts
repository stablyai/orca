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
// A dotted or ported host: a.com/b, localhost:3000/c.
const HOST_ADDRESS_START = /^[^\s/?#.:]*[.:][^\s/?#]*(?:[?#]|\/(?!\/))/
const HTTP_URL_START = /^["'`<([\u201C\u2018]?https?:\/\//i

/** Joins an address that was broken over lines where it was copied: the breaks go, with the indent around
 *  them. In any other text, like words or a list of
 *  addresses with paths, each break becomes one space. */
export function withoutLineBreaks(pasted: string): string {
  const lines = pasted
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
  const [first = '', ...rest] = lines
  const hasScheme = SCHEME_ADDRESS_START.test(first)
  // After a scheme, a line like ghi.jkl&next=/home is part of a token, not a second address.
  const startsNextAddress = (line: string): boolean =>
    HTTP_URL_START.test(line) || (!hasScheme && HOST_ADDRESS_START.test(line))
  const isOneAddress =
    (hasScheme || HOST_ADDRESS_START.test(first)) &&
    !lines.some((line) => /\s/.test(line)) &&
    !rest.some(startsNextAddress)
  return lines.join(isOneAddress ? '' : ' ')
}
