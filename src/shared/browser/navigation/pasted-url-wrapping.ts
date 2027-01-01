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
