import { replaceInlineCodeSpans } from './markdown-inline-code-spans'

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

const WHITESPACE = /\s/

// A link's destination may hold escapes, a quoted title and one level of balanced parentheses, as wiki
// links do. An unbalanced one, or one starting inside an earlier scan, ends at its first `)`.
function plainLinks(line: string): string {
  let plain = ''
  let copied = 0
  let from = 0
  let scanned = 0
  while (true) {
    const open = line.indexOf('[', from)
    const labelEnd = open === -1 ? -1 : line.indexOf(']', open + 1)
    if (labelEnd === -1) {
      return plain + line.slice(copied)
    }
    from = labelEnd + 1
    if (line[from] !== '(') {
      continue
    }
    let close = -1
    if (from >= scanned) {
      let depth = 0
      let quote = ''
      let i = from + 1
      for (; i < line.length; i++) {
        const ch = line[i]
        if (ch === '\\') {
          i++
        } else if (quote) {
          if (ch === quote) {
            quote = ''
          }
        } else if (ch === '(') {
          if (depth !== 0) {
            break
          }
          depth = 1
        } else if (ch === ')') {
          if (depth === 0) {
            close = i
            break
          }
          depth = 0
        } else if ((ch === '"' || ch === "'") && depth === 0 && WHITESPACE.test(line[i - 1])) {
          quote = ch
        }
      }
      scanned = i
    }
    if (close === -1) {
      close = line.indexOf(')', from + 1)
    }
    if (close === -1) {
      return plain + line.slice(copied)
    }
    plain += line.slice(copied, line[open - 1] === '!' ? open - 1 : open)
    plain += line.slice(open + 1, labelEnd)
    copied = from = close + 1
  }
}

function plainInline(line: string): string {
  return plainLinks(line)
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(DOUBLE_UNDERSCORE_EMPHASIS, '$1')
    .replace(SINGLE_UNDERSCORE_EMPHASIS, '$1')
    .replace(SINGLE_STAR_EMPHASIS, '$1$2')
}

/** One line of Markdown as plain words: no `**`, `#`, list marks, code ticks or link syntax. Code
 *  spans keep their contents as written. */
export function markdownPlainLine(line: string): string {
  return plainLine(line, plainInline, replaceInlineCodeSpans)
}

type CodeSpanPass = (line: string, onCodeSpan: (code: string) => string) => string

function plainLine(
  line: string,
  inline: (line: string) => string,
  codeSpans: CodeSpanPass
): string {
  const spans: string[] = []
  // The delimiters are dropped from the input first, so only real code spans become placeholders.
  const unmarked = codeSpans(
    line.replace(DELIMITERS, ''),
    (code) => `${OPEN}${spans.push(code) - 1}${CLOSE}`
  )
    .trim()
    .replace(/^(#{1,6}|>|[-*+]|\d+[.)])(?:\s+|$)/, '')
  return inline(unmarked)
    .replace(PLACEHOLDER, (_, index: string) => spans[Number(index)] ?? '')
    .trim()
}

/** The first line of `text` with words, as plain words, or ''. `lineLimit` bounds the Markdown pass on one
 *  huge line; `skipLine` passes over lines that hold only structure; `inline` replaces the link, `**`, `__`,
 *  single `*` and `_` pass; `codeSpans` replaces the code-span pass. */
export function firstMarkdownPlainLine(
  text: string,
  {
    lineLimit,
    skipLine,
    inline = plainInline,
    codeSpans = replaceInlineCodeSpans
  }: {
    lineLimit?: number
    skipLine?: RegExp
    inline?: (line: string) => string
    codeSpans?: CodeSpanPass
  } = {}
): string {
  // plainLine trims a CRLF's '\r'.
  for (const line of text.split('\n')) {
    const plain = skipLine?.test(line) ? '' : plainLine(line.slice(0, lineLimit), inline, codeSpans)
    if (plain) {
      return plain
    }
  }
  return ''
}
