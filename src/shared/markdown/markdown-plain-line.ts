// Code spans stand aside as numbered placeholders, so marks around them still pair. Built at runtime:
// a literal control or private-use character in source is rewritten raw by the formatter and bundler.
const OPEN = String.fromCharCode(1)
const CLOSE = String.fromCharCode(2)
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')
const DELIMITERS = new RegExp(`[${OPEN}${CLOSE}]`, 'g')
// A `*` between a path separator and another separator or a file extension is a glob (`src/*/x`,
// `C:\repo\*.ts`), as markdown-plain-delimiters reads it: it neither opens nor closes emphasis.
const SEPARATOR_BESIDE_NON_GLOB = String.raw`[/\\](?=\*(?![/\\]|\.\w))`
const SINGLE_STAR_EMPHASIS = new RegExp(
  String.raw`(^|[^\w*/\\]|${SEPARATOR_BESIDE_NON_GLOB})\*((?:[^\s*][^*]*?)?(?:[^\s*/\\]|${SEPARATOR_BESIDE_NON_GLOB}))\*(?=[^\w*]|$)`,
  'g'
)
// A word in any script (設定_名_を確認, файл_конфиг) keeps its `_`.
const SINGLE_UNDERSCORE_EMPHASIS =
  /(?<![\p{L}\p{M}\p{N}_])_([^\s_](?:[^_]*?[^\s_])?)_(?![\p{L}\p{M}\p{N}_])/gu
// `__` inside a word (APP__DATABASE__URL, main__init__) is not a mark; the body never spans another `__`.
const DOUBLE_UNDERSCORE_EMPHASIS =
  /(?<![\p{L}\p{N}_])__(?=\S)((?:(?!__).)+?)(?<=\S)__(?!_*[\p{L}\p{N}])/gu

function plainEmphasis(line: string): string {
  return line
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(DOUBLE_UNDERSCORE_EMPHASIS, '$1')
    .replace(SINGLE_UNDERSCORE_EMPHASIS, '$1')
    .replace(SINGLE_STAR_EMPHASIS, '$1$2')
}

/** One line of Markdown as plain words: no `**`, `#`, list marks, code ticks or link syntax. Code
 *  spans keep their contents as written. */
export function markdownPlainLine(line: string): string {
  return plainLine(line, plainEmphasis)
}

function plainLine(line: string, emphasis: (line: string) => string): string {
  const spans: string[] = []
  // The delimiters are dropped from the input first, so only real code spans become placeholders.
  const unmarked = line
    .replace(DELIMITERS, '')
    .replace(/`([^`]*)`/g, (_, code: string) => `${OPEN}${spans.push(code) - 1}${CLOSE}`)
    .trim()
    .replace(/^(#{1,6}|>|[-*+]|\d+[.)])(?:\s+|$)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  return emphasis(unmarked)
    .replace(PLACEHOLDER, (_, index: string) => spans[Number(index)] ?? '')
    .trim()
}

/** The first line of `text` with words, as plain words, or ''. `lineLimit` bounds the Markdown pass on one
 *  huge line; `skipLine` passes over lines that hold only structure; `emphasis` replaces the `**`, `__`,
 *  single `*` and `_` pass. */
export function firstMarkdownPlainLine(
  text: string,
  {
    lineLimit,
    skipLine,
    emphasis = plainEmphasis
  }: { lineLimit?: number; skipLine?: RegExp; emphasis?: (line: string) => string } = {}
): string {
  // plainLine trims a CRLF's '\r'.
  for (const line of text.split('\n')) {
    const plain = skipLine?.test(line) ? '' : plainLine(line.slice(0, lineLimit), emphasis)
    if (plain) {
      return plain
    }
  }
  return ''
}
