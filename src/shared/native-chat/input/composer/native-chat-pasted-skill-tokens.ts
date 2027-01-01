import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  forEachMarkdownLine
} from '../../../markdown/markdown-fence-scanner'
import { BLANK_LINE, createHtmlBlockTracker } from '../../../markdown/markdown-html-block'
import { createMarkdownBacktickRunLookup } from '../../../markdown/markdown-code-span-runs'
import {
  HEADING_OR_BREAK_LINE,
  INDENTED_CODE,
  indentWidth,
  interruptsParagraph,
  listItemPrefix,
  opensHtmlBlock,
  PARAGRAPH_OR_TABLE_BREAK,
  skipMarkdownBacktickRun,
  splitBlockquotePrefix
} from '../../../markdown/markdown-code-span-scanner'
import { fencedLines, lineAt } from './native-chat-markdown-lines'
import { matchSkillSigil } from './native-chat-picker-triggers'

/** A skill written as its token, with the ` (<folder>/SKILL.md)` some copies put after it. */
export type PastedSkillToken = {
  from: number
  to: number
  token: string
  /** The written ` (<folder>/SKILL.md)`, or empty. */
  suffix: string
}

/** Stands for each character of a pill's text, which holds no skill, word or code of its own. */
export const PILL_CHARACTER = '\uFFFC'

// A second `/` makes it a path; a folder in parentheses would run into the next skill's.
// When a ` (.../SKILL.md)` path follows a token (even before sentence punctuation), never drop the
// path by backtracking to the bare token.
const SKILL_FILE_SUFFIX = String.raw` \([^()\n\uFFFC]+[/\\]SKILL\.md\)`
const TOKEN = new RegExp(
  String.raw`(?<=^|\s)([/$][^\s/\\()\uFFFC]+)(?:(${SKILL_FILE_SUFFIX})(?=[.,;:!?]*(?:\s|$))|(?=\s|$)(?!${SKILL_FILE_SUFFIX}))`,
  'g'
)
// Text a token or path goes on from, so what follows is no new word.
const GOES_ON_BEFORE = /[\w/\\~.:@#$%&=?+-]/
const GOES_ON_AFTER = /[/\\_.:-]/
const SENTENCE_PUNCTUATION_AFTER_PATH = /^[.,;:!?]/

/** Whether `next` may immediately follow a skill token (with `suffix`) without continuing a word. */
export function canSkillTokenEndBefore(next: string, suffix: string): boolean {
  if (next === '' || /\s/u.test(next)) {
    return true
  }
  return suffix !== '' ? SENTENCE_PUNCTUATION_AFTER_PATH.test(next) : !GOES_ON_AFTER.test(next)
}

/** What must separate a skill from the character before it; null when it continues that text. */
export function skillTokenGapBefore(previous: string, suffix: string): '' | ' ' | null {
  if (previous === '' || /\s/u.test(previous)) {
    return ''
  }
  // With its file named after it, it can be nothing but a skill.
  return suffix === '' && GOES_ON_BEFORE.test(previous) ? null : ' '
}

/** The skill tokens standing alone in pasted `text`, judged with the draft on either side of it. */
export function pastedSkillTokens(
  text: string,
  prefix: '/' | '$',
  draft: { before: string; after: string; previous: string; next: string }
): PastedSkillToken[] {
  const found = [...text.matchAll(TOKEN)]
    .map((match) => ({
      from: match.index,
      to: match.index + match[0].length,
      token: match[1],
      suffix: match[2] ?? ''
    }))
    .filter(
      ({ from, to, token, suffix }) =>
        token[0] === prefix &&
        (prefix === '/' || matchSkillSigil(token) !== null) &&
        (from > 0 || skillTokenGapBefore(draft.previous, suffix) !== null) &&
        (to < text.length || canSkillTokenEndBefore(draft.next, suffix))
    )
  const inCode = offsetsInCode(
    `${draft.before}${text}${draft.after}`,
    found.map(({ from }) => draft.before.length + from)
  )
  return found.filter((_, index) => !inCode[index])
}

/** Which of the ascending `offsets` sit in code: a fenced block, fences included, or inline code. */
export function offsetsInCode(text: string, offsets: readonly number[]): boolean[] {
  const inside: boolean[] = []
  if (offsets.length === 0) {
    return inside
  }
  for (const { line, block } of fencedLines(text)) {
    while (inside.length < offsets.length && offsets[inside.length] <= line.end) {
      inside.push(block !== null)
    }
    if (inside.length === offsets.length) {
      break
    }
  }
  const spans = inlineCodeSpans(text)
  let span = spans.next()
  return offsets.map((offset, index) => {
    while (!span.done && span.value.to <= offset) {
      span = spans.next()
    }
    return inside[index] || (!span.done && span.value.from <= offset)
  })
}

/** Inline code in order. One nothing closes yet runs to its line's end: its closer may still come. */
function* inlineCodeSpans(text: string): Generator<{ from: number; to: number }, void> {
  let from = text.indexOf('`')
  if (from === -1) {
    return
  }
  const scanner = createParagraphCodeSpanScanner(text)
  while (from !== -1) {
    const runEnd = skipMarkdownBacktickRun(text, from)
    const to =
      scanner.findSpanEnd(from) ?? (isEscaped(text, from) ? runEnd : lineAt(text, from).end)
    yield { from, to }
    from = text.indexOf('`', Math.max(to, runEnd))
  }
}

const SINGLE_LINE_HEADING_OR_SETEXT =
  /^ {0,3}(?:#{1,6}(?:\s|$)|(?:-[\t ]*){3,}$|(?:_[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:=+|-+)[ \t]*$)/
const LIST_OR_HTML_START = /^(?:(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$))/
const TABLE_DELIMITER_ROW = /^(?=[^\n]*[:|]) {0,3}(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$/
const LEADING_SPACE = /^[ \t]*/

function stripColumns(line: string, target: number): string {
  let col = 0
  let index = 0
  while (index < line.length && col < target) {
    const code = line.charCodeAt(index)
    if (code === 32) {
      col += 1
      index += 1
    } else if (code === 9) {
      const next = col + 4 - (col % 4)
      if (next > target) {
        return ' '.repeat(next - target) + line.slice(index + 1)
      }
      col = next
      index += 1
    } else {
      break
    }
  }
  return line.slice(index)
}

function isEscapedInLine(content: string, index: number, lineStart: number): boolean {
  let cursor = index
  while (cursor > lineStart && content[cursor - 1] === '\\') {
    cursor -= 1
  }
  return (index - cursor) % 2 === 1
}

function countTableCells(line: string): number {
  const trimmed = line.trim()
  let count = 1
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed[index] === '|' && !isEscapedInLine(trimmed, index, 0)) {
      count += 1
    }
  }
  if (trimmed.startsWith('|')) {
    count -= 1
  }
  if (trimmed.endsWith('|') && !isEscapedInLine(trimmed, trimmed.length - 1, 0)) {
    count -= 1
  }
  return count
}

function readTableDelimiter(
  content: string,
  nextLineStart: number,
  column: number
): { depth: number; rest: string } | null {
  if (nextLineStart >= content.length) {
    return null
  }
  const next = content.slice(nextLineStart, findMarkdownLineEnd(content, nextLineStart))
  const quote = splitBlockquotePrefix(next)
  const rest =
    column > 0 && indentWidth(quote.rest) >= column ? stripColumns(quote.rest, column) : quote.rest
  return TABLE_DELIMITER_ROW.test(rest) ? { depth: quote.depth, rest } : null
}

/** Single-pass O(N) backtick indexer that tracks open list items so non-`1.` lines inside a
 *  paragraph (top-level or indented inside a list item) do not split inline code spans. */
function createParagraphCodeSpanScanner(content: string) {
  const starts: number[] = []
  const lengths: number[] = []
  const blocks: number[] = []
  const escaped: boolean[] = []
  const runsByLength = new Map<number, number[]>()

  let fence = createMarkdownFenceTracker()
  const html = createHtmlBlockTracker('markdown')
  const items: { depth: number; column: number }[] = []
  let previousWasBoundary = true
  let previousQuoteDepth = 0
  let insideTable = false
  let insideTableCells = false
  let tableInListItem = false
  let lastBlockStart = 0

  forEachMarkdownLine(content, (lineStart, lineEnd, nextLineStart) => {
    const line = content.slice(lineStart, lineEnd)
    let quote = splitBlockquotePrefix(line)
    if (html.insideBlock) {
      html.consume(quote.rest, false)
      previousWasBoundary = true
      insideTable = false
      insideTableCells = false
      return
    }
    const top = items.at(-1)
    const rawIndent = indentWidth(top && quote.depth > top.depth ? line : quote.rest)
    const trimmed = quote.rest.trimStart()
    const canDedent =
      trimmed.length > 0 &&
      (previousWasBoundary ||
        fence.insideFence ||
        LIST_OR_HTML_START.test(trimmed) ||
        PARAGRAPH_OR_TABLE_BREAK.test(quote.rest) ||
        interruptsParagraph(trimmed))
    let parent = top
    while (parent && (quote.depth < parent.depth || (canDedent && rawIndent < parent.column))) {
      items.pop()
      parent = items.at(-1)
    }
    const endsItem = parent !== top
    let column = parent?.column ?? 0
    if (column && rawIndent < column + 4) {
      const nested = splitBlockquotePrefix(trimmed)
      if (nested.depth > 0) {
        quote = { depth: quote.depth + nested.depth, rest: nested.rest }
        column = 0
      }
    }
    if (fence.insideFence) {
      if (!endsItem && quote.depth >= previousQuoteDepth) {
        if (quote.depth === previousQuoteDepth) {
          fence.consume(column > 0 ? stripColumns(quote.rest, column) : quote.rest)
        }
        previousWasBoundary = true
        insideTable = false
        insideTableCells = false
        return
      }
      fence = createMarkdownFenceTracker()
    }

    let inner = column > 0 && rawIndent >= column ? stripColumns(quote.rest, column) : quote.rest
    const startsBlock = previousWasBoundary || endsItem || quote.depth !== previousQuoteDepth
    let opensLeafBlock = false
    if (
      startsBlock
        ? /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/.test(inner) ||
          PARAGRAPH_OR_TABLE_BREAK.test(inner)
        : PARAGRAPH_OR_TABLE_BREAK.test(inner)
    ) {
      opensLeafBlock = true
      let item = listItemPrefix(inner)
      while (item) {
        column += item.column
        items.push({ depth: quote.depth, column })
        const afterItem = inner.slice(item.length)
        const nestedQuote = splitBlockquotePrefix(afterItem)
        if (nestedQuote.depth > 0) {
          quote = { depth: quote.depth + nestedQuote.depth, rest: nestedQuote.rest }
          inner = nestedQuote.rest
          break
        }
        inner = afterItem
        item = listItemPrefix(inner)
      }
    }

    const isBoundary =
      html.consume(inner, opensHtmlBlock(inner)) ||
      BLANK_LINE.test(inner) ||
      (startsBlock && INDENTED_CODE.test(inner)) ||
      HEADING_OR_BREAK_LINE.test(inner) ||
      fence.consume(inner)
    if (isBoundary) {
      insideTable = false
      insideTableCells = false
      lastBlockStart = lineStart
      previousWasBoundary = true
      previousQuoteDepth = quote.depth
      return
    }

    const isDelimiterRow = TABLE_DELIMITER_ROW.test(inner)
    const delimiter = !isDelimiterRow ? readTableDelimiter(content, nextLineStart, column) : null
    const isTableHeader = delimiter !== null
    if (
      insideTableCells &&
      (quote.depth !== previousQuoteDepth ||
        BLANK_LINE.test(inner) ||
        INDENTED_CODE.test(inner) ||
        PARAGRAPH_OR_TABLE_BREAK.test(inner) ||
        (tableInListItem && opensLeafBlock))
    ) {
      insideTableCells = false
    }
    if (
      delimiter !== null &&
      quote.depth === delimiter.depth &&
      (LEADING_SPACE.exec(inner)?.[0] ?? '') === (LEADING_SPACE.exec(delimiter.rest)?.[0] ?? '') &&
      !INDENTED_CODE.test(inner) &&
      !SINGLE_LINE_HEADING_OR_SETEXT.test(inner) &&
      !opensLeafBlock &&
      !/^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/.test(delimiter.rest) &&
      !PARAGRAPH_OR_TABLE_BREAK.test(delimiter.rest) &&
      countTableCells(inner) === countTableCells(delimiter.rest)
    ) {
      insideTableCells = true
      tableInListItem = items.length > 0 || /^[ \t]/.test(inner)
    }
    insideTable = insideTable || isDelimiterRow
    const endsWithLine = SINGLE_LINE_HEADING_OR_SETEXT.test(inner) || isTableHeader || insideTable
    const startsLeafBlock = endsWithLine || quote.depth > previousQuoteDepth || opensLeafBlock
    if (previousWasBoundary || endsItem || startsLeafBlock) {
      lastBlockStart = lineStart
    }
    previousWasBoundary = endsWithLine
    previousQuoteDepth = quote.depth

    let index = lineStart
    while (index < lineEnd) {
      if (
        insideTableCells &&
        content[index] === '|' &&
        !isEscapedInLine(content, index, lineStart)
      ) {
        lastBlockStart = index + 1
      }
      if (content[index] !== '`') {
        index += 1
        continue
      }
      const runStart = index
      index = skipMarkdownBacktickRun(content, index)
      const runLength = index - runStart
      const runsOfLength = runsByLength.get(runLength)
      if (runsOfLength) {
        runsOfLength.push(starts.length)
      } else {
        runsByLength.set(runLength, [starts.length])
      }
      starts.push(runStart)
      lengths.push(runLength)
      blocks.push(lastBlockStart)
      escaped.push(isEscapedInLine(content, runStart, lineStart))
    }
  })

  return createMarkdownBacktickRunLookup(starts, lengths, runsByLength, blocks, escaped)
}

function isEscaped(text: string, at: number): boolean {
  let start = at
  while (text[start - 1] === '\\') {
    start--
  }
  return (at - start) % 2 === 1
}

/** Whether a listed skill file is the one written after a token; `home` is what its `~` stands for,
 *  and with none known a path under `~` names no file. */
export function isWrittenSkillFile(suffix: string, file: string, home?: string): boolean {
  const written = withSlashes(suffix.slice(2, -1))
  const listed = withSlashes(file)
  if (!written.startsWith('~/')) {
    return isSamePath(written, listed)
  }
  return Boolean(home) && isSamePath(withSlashes(`${home}${written.slice(1)}`), listed)
}

function withSlashes(path: string): string {
  return path.replace(/[\\/]+/g, '/')
}

function isSamePath(left: string, right: string): boolean {
  // Windows paths differ in case without differing in file.
  return left === right || (/^[a-z]:\//i.test(left) && left.toLowerCase() === right.toLowerCase())
}
