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

// A scheme, or a dotted or ported host with something after it: https://a, a.com/b, localhost:3000/c.
const ADDRESS_START = /^[^\s/?#.:]*[.:][^\s/?#]*[/?#]/

/** Joins an address that was broken over lines where it was copied: the breaks go, with the indent around
 *  them. In any other text, like words or a list of URLs, each break becomes one space. */
export function withoutLineBreaks(pasted: string): string {
  const lines = pasted
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
  const isOneAddress =
    ADDRESS_START.test(lines[0] ?? '') &&
    !lines.some((line, index) => /\s/.test(line) || (index > 0 && /^https?:\/\//i.test(line)))
  return lines.join(isOneAddress ? '' : ' ')
}
