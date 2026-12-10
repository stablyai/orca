// Code spans stand aside as numbered placeholders, so marks around them still pair. Built at runtime:
// a literal control or private-use character in source is rewritten raw by the formatter and bundler.
const OPEN = String.fromCharCode(1)
const CLOSE = String.fromCharCode(2)
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')
const DELIMITERS = new RegExp(`[${OPEN}${CLOSE}]`, 'g')

/** One line of Markdown as plain words: no `**`, `#`, list marks, code ticks or link syntax. Code
 *  spans keep their contents as written. */
export function markdownPlainLine(line: string): string {
  const spans: string[] = []
  // The delimiters are dropped from the input first, so only real code spans become placeholders.
  return (
    line
      .replace(DELIMITERS, '')
      .replace(/`([^`]*)`/g, (_, code: string) => `${OPEN}${spans.push(code) - 1}${CLOSE}`)
      .trim()
      .replace(/^(#{1,6}|>|[-*+]|\d+[.)])(?:\s+|$)/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      // Emphasis stripping runs as two passes (one per delimiter) so the body may
      // contain the other mark (*snake_case*, _2 * 3 = 6_). Each pass requires the
      // delimiters to match and the span to start and end non-whitespace;
      // mismatched pairs (*mixed_) stay literal (#63059).
      .replace(/(^|[^\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?=[^\w*]|$)/g, '$1$2')
      .replace(/(^|[^\w*])_([^_\s](?:[^_]*[^_\s])?)_(?=[^\w_]|$)/g, '$1$2')
      .replace(PLACEHOLDER, (_, index: string) => spans[Number(index)] ?? '')
      .trim()
  )
}

/** The first line of `text` with words, as plain words, or ''. `lineLimit` bounds the Markdown pass on one
 *  huge line; `skipLine` passes over lines that hold only structure. */
export function firstMarkdownPlainLine(
  text: string,
  { lineLimit, skipLine }: { lineLimit?: number; skipLine?: RegExp } = {}
): string {
  // markdownPlainLine trims a CRLF's '\r'.
  for (const line of text.split('\n')) {
    const plain = skipLine?.test(line) ? '' : markdownPlainLine(line.slice(0, lineLimit))
    if (plain) {
      return plain
    }
  }
  return ''
}
