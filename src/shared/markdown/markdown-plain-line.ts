import { replaceInlineCodeSpans } from './markdown-inline-code-spans'

// Code spans stand aside as numbered placeholders, so marks around them still pair. Built at runtime:
// a literal control or private-use character in source is rewritten raw by the formatter and bundler.
const OPEN = String.fromCharCode(1)
const CLOSE = String.fromCharCode(2)
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')
const DELIMITERS = new RegExp(`[${OPEN}${CLOSE}]`, 'g')
// A `*` between a path separator and another separator or a file extension is a glob (`src/*/x`,
// `C:\repo\*.ts`), as markdown-plain-delimiters reads it: it neither opens nor closes emphasis.
// The lookahead also covers the `**` of globs (`src/**/x`).
const SEPARATOR_BESIDE_NON_GLOB = String.raw`[/\\](?=\*{1,2}(?![/\\]|\.\w))`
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
// Bold marks as markdown-plain-delimiters reads them: each `**` must flank like an emphasis delimiter,
// so stars in globs (`src/**/x`, `**/*.ts`), exponents (`2**10`) and spaced runs (`a ** b`) survive.
const DOUBLE_STAR_EMPHASIS = /(?<!\*)\*\*(?!\*)([\s\S]+?)(?<!\*)\*\*(?!\*)/g

const WHITESPACE = /\s/
const PUNCTUATION = /[\p{P}\p{S}]/u
const CJK = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u
const ASCII_ALNUM = /[A-Za-z0-9]/

function unboldDoubleStar(line: string, body: string, offset: number): string {
  const before = line[offset - 1] ?? ''
  const first = body[0]
  const last = body.at(-1) as string
  const afterAt = offset + 4 + body.length
  const after = line[afterAt] ?? ''
  const sep = (ch: string) => ch === '/' || ch === '\\'
  const ext = (ch: string, follow: string) => ch === '.' && /\w/.test(follow)
  const digitFlanked = (prev: string, next: string) =>
    ASCII_ALNUM.test(prev) && ASCII_ALNUM.test(next) && (/\d/.test(prev) || /\d/.test(next))
  if (
    (sep(before) && (sep(first) || ext(first, body[1] ?? ''))) ||
    (sep(last) && (sep(after) || ext(after, line[afterAt + 1] ?? ''))) ||
    digitFlanked(before, first) ||
    digitFlanked(last, after)
  ) {
    return `**${body}**`
  }
  const prevIsSpace = !before || WHITESPACE.test(before)
  const openable =
    !WHITESPACE.test(first) &&
    (!PUNCTUATION.test(first) || prevIsSpace || PUNCTUATION.test(before) || CJK.test(before))
  const closeable =
    !WHITESPACE.test(last) &&
    (!PUNCTUATION.test(last) ||
      !after ||
      WHITESPACE.test(after) ||
      PUNCTUATION.test(after) ||
      CJK.test(after))
  return openable && closeable ? body : `**${body}**`
}

function indexOrEnd(line: string, ch: string, from: number): number {
  const index = line.indexOf(ch, from)
  return index === -1 ? line.length : index
}

// A label pairs its brackets, so `[Release [draft]](url)` keeps `[draft]`, and a link inside it keeps
// only its own label. A link's destination may hold escapes, a quoted title and one level of balanced
// parentheses, as wiki links do. An unbalanced one, or one starting inside an earlier scan, ends at its
// first `)`. Each `[`, `\[` and `\]` reserves a drop slot in line order and a link fills the slots of its
// marks, so the drops stay in line order however deep labels nest.
function plainLinks(line: string): string {
  if (!line.includes('](')) {
    return line
  }
  const dropFrom: number[] = []
  const dropTo: number[] = []
  const openSlots: number[] = []
  const escapeSlots: number[] = []
  let scanned = 0
  let nextOpen = indexOrEnd(line, '[', 0)
  let nextClose = indexOrEnd(line, ']', 0)
  let nextEscape = indexOrEnd(line, '\\', 0)
  for (let resume = 0; ;) {
    if (nextOpen < resume) {
      nextOpen = indexOrEnd(line, '[', resume)
    }
    if (nextClose < resume) {
      nextClose = indexOrEnd(line, ']', resume)
    }
    if (nextEscape < resume) {
      nextEscape = indexOrEnd(line, '\\', resume)
    }
    const at = Math.min(nextOpen, nextClose, nextEscape)
    if (at === line.length) {
      break
    }
    resume = at + 1
    if (at === nextEscape) {
      if (line[at + 1] === '[' || line[at + 1] === ']') {
        escapeSlots.push(dropFrom.length)
        dropFrom.push(-1)
        dropTo.push(at + 1)
      }
      resume = at + 2
      continue
    }
    if (at === nextOpen) {
      openSlots.push(dropFrom.length)
      dropFrom.push(-1)
      dropTo.push(at + 1)
      continue
    }
    const openSlot = openSlots.pop()
    const from = at + 1
    if (openSlot === undefined || line[from] !== '(') {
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
      break
    }
    const open = dropTo[openSlot] - 1
    dropFrom[openSlot] = line[open - 1] === '!' ? open - 1 : open
    for (
      let slot = escapeSlots.at(-1);
      slot !== undefined && slot > openSlot;
      slot = escapeSlots.at(-1)
    ) {
      dropFrom[slot] = dropTo[slot] - 1
      escapeSlots.pop()
    }
    dropFrom.push(at)
    dropTo.push(close + 1)
    resume = close + 1
  }
  let plain = ''
  let copied = 0
  for (let slot = 0; slot < dropFrom.length; slot++) {
    if (dropFrom[slot] !== -1) {
      plain += line.slice(copied, dropFrom[slot])
      copied = dropTo[slot]
    }
  }
  return plain + line.slice(copied)
}

function plainInline(line: string): string {
  return plainLinks(line)
    .replace(DOUBLE_STAR_EMPHASIS, (_whole: string, body: string, offset: number) =>
      unboldDoubleStar(line, body, offset)
    )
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
