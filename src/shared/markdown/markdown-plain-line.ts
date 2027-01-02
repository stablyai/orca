import { isGitHubCalloutMarker } from './github-callout-marker-line'
import { GLOB_DOUBLE_STAR_PATTERN, replaceQuotedGlobs } from './markdown-glob-stars'
import { replaceInlineCodeSpans } from './markdown-inline-code-spans'
import { execAt, findDunderEnd } from './markdown-plain-delimiters'
import {
  ESCAPABLE_ASCII_PUNCT,
  WINDOWS_PATH,
  trimTrailingEmphasisMarks
} from './markdown-plain-inline'

// Code spans stand aside as numbered placeholders, so marks around them still pair. Built at runtime:
// a literal control or private-use character in source is rewritten raw by the formatter and bundler.
const OPEN = String.fromCharCode(1)
const CLOSE = String.fromCharCode(2)
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')
// Escaped punctuation and Windows paths stand aside too, so no emphasis pass can consume them.
const LITERAL_OPEN = String.fromCharCode(3)
const LITERAL_CLOSE = String.fromCharCode(4)
const LITERAL_PLACEHOLDER = new RegExp(`${LITERAL_OPEN}(\\d+)${LITERAL_CLOSE}`, 'g')
const DELIMITERS = new RegExp(`[${OPEN}${CLOSE}${LITERAL_OPEN}${LITERAL_CLOSE}]`, 'g')
// A `*` between a path separator and another separator or a file extension is a glob (`src/*/x`,
// `C:\repo\*.ts`), as markdown-plain-delimiters reads it: it neither opens nor closes emphasis.
const SEPARATOR_BESIDE_NON_GLOB = String.raw`[/\\](?=\*(?![/\\]|\.\w))`
const SINGLE_STAR_EMPHASIS = new RegExp(
  String.raw`(^|[^\w*/\\]|${SEPARATOR_BESIDE_NON_GLOB})\*((?:[^\s*][^*]*?)?(?:[^\s*/\\]|${SEPARATOR_BESIDE_NON_GLOB}))\*(?=[^\w*]|$)`,
  'g'
)
// `**` that would open bold in math (`2**10`, `x**2`) is text; a closer after or before a digit still closes
// (`**1**st`). A mark has no space on its inner side (`a ** b`, `**kwargs and **opts`).
const MATH_STARS = String.raw`(?<=\d)\*\*(?=[A-Za-z0-9])|(?<=[A-Za-z])\*\*(?=\d)`
const DOUBLE_STAR_EMPHASIS = new RegExp(
  String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN}|${MATH_STARS})\*\*(?=\S)((?:${GLOB_DOUBLE_STAR_PATTERN}|(?!\*\*).)+?)(?<=\S)(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*`,
  'g'
)
const MAX_DOUBLE_STAR_PASSES = 8
// A word in any script (設定_名_を確認, файл_конфиг) keeps its `_`.
const SINGLE_UNDERSCORE_EMPHASIS =
  /(?<![\p{L}\p{M}\p{N}_])_([^\s_](?:[^_]*?[^\s_])?)_(?![\p{L}\p{M}\p{N}_])/gu
// `__` inside a word (APP__DATABASE__URL, main__init__) is not a mark; the body never spans another `__`.
const DOUBLE_UNDERSCORE_EMPHASIS =
  /(?<![\p{L}\p{N}_])__(?=\S)((?:(?!__).)+?)(?<=\S)__(?!_*[\p{L}\p{N}])/gu

const ASCII_ALNUM = /[A-Za-z0-9]/

/** True when a backslash before `char` escapes it rather than staying a literal path separator. */
function isEscapableMarkdownPunctuation(char: string | undefined): char is string {
  return char !== undefined && ESCAPABLE_ASCII_PUNCT.has(char)
}

/** The drive-rooted or UNC Windows path or glob starting at `index`, or '' when none starts there. */
function matchWindowsPathAt(text: string, index: number): string {
  const ch = text[index]
  const prevCh = text[index - 1] ?? ''
  const starts =
    (ch === '\\' && text[index + 1] === '\\' && (!prevCh || /[\s(*_~"'[=,:]/.test(prevCh))) ||
    (text[index + 1] === ':' && text[index + 2] === '\\' && !ASCII_ALNUM.test(prevCh))
  return starts ? trimTrailingEmphasisMarks(execAt(WINDOWS_PATH, text, index)?.[0] ?? '') : ''
}

const WHITESPACE = /\s/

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

// Nested bold (`**a **b** c**`) and long star runs unwrap one level per pass.
function plainDoubleStars(line: string): string {
  let plain = line
  for (let pass = 0; pass < MAX_DOUBLE_STAR_PASSES; pass++) {
    const next = plain.replace(DOUBLE_STAR_EMPHASIS, '$1')
    if (next === plain) {
      break
    }
    plain = next
  }
  return plain
}

function plainInline(line: string, hold: (span: string) => string): string {
  return plainDoubleStars(replaceQuotedGlobs(plainLinks(line), hold))
    .replace(DOUBLE_UNDERSCORE_EMPHASIS, (mark: string, body: string, at: number, text: string) =>
      // A dunder (`__init__.py`, `__tests__/`) is a name, as markdownPlainText reads it.
      findDunderEnd(text, at) === at + mark.length ? mark : body
    )
    .replace(SINGLE_UNDERSCORE_EMPHASIS, '$1')
    .replace(SINGLE_STAR_EMPHASIS, '$1$2')
}

function stripBlockMarks(line: string): string {
  return line
    .replace(/^(?:>(?=[\s>]|$)\s*)+/, '')
    .replace(
      /^(?:#{1,6}(?:\s+|$)|(?:[-*+]|\d+[.)])(?:\s+|$)(?:\[[ xX]\]\s+|(?:>(?=[\s>]|$)\s*)+)?)/,
      ''
    )
}

type CodeSpanPass = (line: string, onCodeSpan: (code: string) => string) => string

function plainLine(
  line: string,
  inline: ((line: string) => string) | undefined,
  codeSpans: CodeSpanPass,
  blockMarks: (line: string) => string
): string {
  const spans: string[] = []
  const literals: string[] = []
  // The delimiters are dropped from the input first, so only real code spans become placeholders.
  const hold = (code: string) => `${OPEN}${spans.push(code) - 1}${CLOSE}`
  const trimmed = codeSpans(protectLiterals(line.replace(DELIMITERS, ''), literals), hold).trim()
  const content = blockMarks(trimmed)
  return (inline ? inline(content) : plainInline(content, hold))
    .replace(PLACEHOLDER, (_, index: string) => spans[Number(index)] ?? '')
    .replace(LITERAL_PLACEHOLDER, (_, index: string) => literals[Number(index)] ?? '')
    .trim()
}

/** A backslash escape means its character literally, so `\*x\*` must not reach the emphasis pass,
 *  which would drop the escaped char and leave the backslash. `C:\...`/`\\server\...` stay paths. */
function protectLiterals(line: string, literals: string[]): string {
  let text = ''
  const placeholder = (literal: string): string =>
    `${LITERAL_OPEN}${literals.push(literal) - 1}${LITERAL_CLOSE}`
  for (let index = 0; index < line.length;) {
    const path = matchWindowsPathAt(line, index)
    // A bracket or backtick ends a link or code span; plainLinks and codeSpans still need to see it.
    const stop = path.search(/[[\]`]/)
    const literal = stop === -1 ? path : path.slice(0, stop)
    if (literal) {
      text += placeholder(literal)
      index += literal.length
      continue
    }
    const escaped = line[index] === '\\' ? line[index + 1] : undefined
    if (isEscapableMarkdownPunctuation(escaped)) {
      text += placeholder(escaped)
      index += 2
      continue
    }
    text += line[index] ?? ''
    index += 1
  }
  return text
}

/** The first line of `text` with words, as plain words, or ''. `lineLimit` bounds the Markdown pass on one
 *  huge line; `skipLine` passes over lines that hold only structure; `inline` replaces the link, `**`, `__`,
 *  single `*` and `_` pass; `codeSpans` replaces the code-span pass; `blockMarks` replaces the
 *  leading quote, heading and list mark strip; `keepAlertMarker` keeps an alert's marker line. */
export function firstMarkdownPlainLine(
  text: string,
  {
    lineLimit,
    skipLine,
    inline,
    codeSpans = replaceInlineCodeSpans,
    blockMarks = stripBlockMarks,
    keepAlertMarker = false
  }: {
    lineLimit?: number
    skipLine?: RegExp
    inline?: (line: string) => string
    codeSpans?: CodeSpanPass
    blockMarks?: (line: string) => string
    keepAlertMarker?: boolean
  } = {}
): string {
  const lines = text.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    // An alert draws its marker as a title, so its words start on the next line.
    const plain =
      skipLine?.test(line) || (!keepAlertMarker && isGitHubCalloutMarker(lines, index))
        ? ''
        : plainLine(line.slice(0, lineLimit), inline, codeSpans, blockMarks)
    if (plain) {
      return plain
    }
  }
  return ''
}
