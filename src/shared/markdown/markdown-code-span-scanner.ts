import { BLANK_LINE, createHtmlBlockTracker } from './markdown-html-block'
import {
  createMarkdownBacktickRunLookup,
  type MarkdownCodeSpanScanner
} from './markdown-code-span-runs'

import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  forEachMarkdownLine
} from './markdown-fence-scanner'

export { BLANK_LINE } from './markdown-html-block'
const BLOCKQUOTE_PREFIX = /^(?: {0,3}>[ \t]?)+/
export const INDENTED_CODE = /^(?: {4}| {0,3}\t)/
const LEADING_WHITESPACE = /^[ \t]*/

// Match marked’s block tags: div interrupts a paragraph, while br stays inline.
export const HTML_BLOCK_TAG =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul'

const HEADING_OR_BREAK = '#{1,6}(?:\\s|$)|(?:-[\\t ]*){3,}$|(?:_[ \\t]*){3,}$|(?:\\*[ \\t]*){3,}$'
const HTML_BLOCK_START = [
  `</?(?:${HTML_BLOCK_TAG})(?: +|/?>|$)`,
  '<(?:script|pre|style|textarea|!--)' // a declaration or PI does not interrupt
].join('|')

export const HEADING_OR_BREAK_LINE = new RegExp(`^ {0,3}(?:${HEADING_OR_BREAK})`)

// These single-line blocks force the next line into a new block.
const SINGLE_LINE_BLOCK = new RegExp(`^ {0,3}(?:${HEADING_OR_BREAK}|(?:=+|-+)[ \\t]*$)`)

// Match marked’s paragraph interruptions so backticks cannot pair across leaf blocks.
// Later ordinals open list items even though only 1 interrupts paragraphs; extra splitting only costs a check.
const LEAF_BLOCK_START = new RegExp(
  `^ {0,3}(?:(?:[*+-]|\\d{1,9}[.)])(?:[ \\t]|$)|${HTML_BLOCK_START})`,
  'i'
)

// marked ends table body rows only at these blocks, so later ordinals and setext-like lines stay rows.
export const PARAGRAPH_OR_TABLE_BREAK = new RegExp(
  `^ {0,3}(?:${HEADING_OR_BREAK}|(?:[*+-]|1[.)])[ \\t]|${HTML_BLOCK_START})`,
  'i'
)

// marked recognizes a GFM delimiter row before validating cell counts and ends the preceding paragraph.
const TABLE_DELIMITER_ROW = /^(?=[^\n]*[:|]) {0,3}(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$/

export function splitBlockquotePrefix(line: string): { depth: number; rest: string } {
  const prefix = BLOCKQUOTE_PREFIX.exec(line)?.[0]
  if (!prefix) {
    return { depth: 0, rest: line }
  }
  let depth = 0
  for (const character of prefix) {
    if (character === '>') {
      depth += 1
    }
  }
  return { depth, rest: line.slice(prefix.length) }
}

function findTableDelimiterAhead(
  content: string,
  start: number
): { depth: number; rest: string } | null {
  if (start >= content.length) {
    return null
  }
  const next = content.slice(start, findMarkdownLineEnd(content, start))
  const quote = splitBlockquotePrefix(next)
  return TABLE_DELIMITER_ROW.test(quote.rest) ? quote : null
}

function isEscapedAt(content: string, index: number, lineStart: number): boolean {
  let cursor = index
  while (cursor > lineStart && content[cursor - 1] === '\\') {
    cursor -= 1
  }
  return (index - cursor) % 2 === 1
}

function endsTableRows(line: string): boolean {
  return BLANK_LINE.test(line) || INDENTED_CODE.test(line) || PARAGRAPH_OR_TABLE_BREAK.test(line)
}

function leadingWhitespace(line: string): string {
  return LEADING_WHITESPACE.exec(line)?.[0] ?? ''
}

function countTableCells(line: string): number {
  const trimmed = line.trim()
  let count = 1
  for (let index = 0; index < trimmed.length; index += 1) {
    if (trimmed[index] === '|' && !isEscapedAt(trimmed, index, 0)) {
      count += 1
    }
  }
  if (trimmed.startsWith('|')) {
    count -= 1
  }
  if (trimmed.endsWith('|') && !isEscapedAt(trimmed, trimmed.length - 1, 0)) {
    count -= 1
  }
  return count
}

/** Index backtick runs once so each lookup binary-searches instead of rescanning the remaining document. */
export function createMarkdownCodeSpanScanner(content: string): MarkdownCodeSpanScanner {
  const starts: number[] = []
  const lengths: number[] = []
  // marked pairs backticks only within one leaf block, excluding blank lines, fences and new blocks.
  const blocks: number[] = []
  const escaped: boolean[] = []
  const runsByLength = new Map<number, number[]>()

  scanInlineBlocks(content, (runStart, runLength, lineStart, lastBlockStart) => {
    const runsOfLength = runsByLength.get(runLength)
    if (runsOfLength) {
      runsOfLength.push(starts.length)
    } else {
      runsByLength.set(runLength, [starts.length])
    }
    starts.push(runStart)
    lengths.push(runLength)
    blocks.push(lastBlockStart)
    escaped.push(isEscapedAt(content, runStart, lineStart))
  })
  return createMarkdownBacktickRunLookup(starts, lengths, runsByLength, blocks, escaped)
}

// Inline content cannot span a list fence, quoted code, or a raw HTML block.
function inlineBlockReader(indexRuns: boolean) {
  let fence = createMarkdownFenceTracker()
  if (indexRuns) {
    return (line: string) => {
      const inside = fence.insideFence
      return fence.consume(line) || inside || BLANK_LINE.test(line)
        ? null
        : splitBlockquotePrefix(line)
    }
  }
  const inHtml = createHtmlBlockTracker(false)
  let depth = 0
  let listFence = false
  return (line: string, inList: boolean) => {
    const quote = splitBlockquotePrefix(line)
    if (fence.insideFence) {
      if (quote.depth >= depth) {
        if (quote.depth === depth) {
          fence.consume(listFence ? quote.rest.trimStart() : quote.rest)
        }
        return null
      }
      fence = createMarkdownFenceTracker()
    }
    const { rest } = quote
    const item = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(rest)
    const inner = item ? splitBlockquotePrefix(rest.slice(item[0].length)) : quote
    listFence = Boolean(item) || inList
    depth = item ? quote.depth + inner.depth : quote.depth
    const text = inList ? inner.rest.trimStart() : inner.rest
    const boundary =
      inHtml(text, text.trimStart().startsWith('<') && PARAGRAPH_OR_TABLE_BREAK.test(text)) ||
      BLANK_LINE.test(text) ||
      HEADING_OR_BREAK_LINE.test(text) ||
      fence.consume(text)
    return boundary ? null : quote
  }
}

export function lastMarkdownInlineBlockStart(content: string): number {
  return scanInlineBlocks(content)
}

function scanInlineBlocks(
  content: string,
  visitRun?: (start: number, length: number, lineStart: number, blockStart: number) => void
): number {
  const readLine = inlineBlockReader(Boolean(visitRun))
  let lastBlockStart = 0
  let previousWasBoundary = true
  let previousQuoteDepth = 0
  let insideTable = false
  let insideTableCells = false
  // Inside a list item, any list marker opens the next item and so ends the table.
  let tableInListItem = false
  let leafBlockSinceBlank = false

  forEachMarkdownLine(content, (lineStart, lineEnd, nextLineStart) => {
    const line = content.slice(lineStart, lineEnd)
    const quote = readLine(line, leafBlockSinceBlank)
    const isBoundary = quote === null
    if (isBoundary) {
      insideTable = false
    }
    const quoteDepth = quote ? quote.depth : previousQuoteDepth
    const isDelimiterRow = quote !== null && TABLE_DELIMITER_ROW.test(quote.rest)
    const delimiter =
      quote !== null && !isDelimiterRow ? findTableDelimiterAhead(content, nextLineStart) : null
    const isTableHeader = delimiter !== null
    const opensLeafBlock = quote !== null && LEAF_BLOCK_START.test(quote.rest)
    if (
      insideTableCells &&
      (quote === null ||
        quote.depth !== previousQuoteDepth ||
        endsTableRows(quote.rest) ||
        (tableInListItem && opensLeafBlock))
    ) {
      insideTableCells = false
    }
    // marked only builds a table when the header and delimiter rows have the same cell count. A setext
    // underline header or a `- |---|` delimiter after a lazy line is not a table there, so skip those.
    // Differing indents usually mean a lazy continuation whose container layout this scanner does not model.
    if (
      quote !== null &&
      delimiter !== null &&
      quote.depth === delimiter.depth &&
      leadingWhitespace(quote.rest) === leadingWhitespace(delimiter.rest) &&
      !endsTableRows(quote.rest) &&
      !SINGLE_LINE_BLOCK.test(quote.rest) &&
      !opensLeafBlock &&
      !LEAF_BLOCK_START.test(delimiter.rest) &&
      countTableCells(quote.rest) === countTableCells(delimiter.rest)
    ) {
      insideTableCells = true
      tableInListItem = leafBlockSinceBlank || /^[ \t]/.test(quote.rest)
    }
    leafBlockSinceBlank = !isBoundary && (leafBlockSinceBlank || opensLeafBlock)
    insideTable = insideTable || isDelimiterRow
    // marked parses every cell on its own, so each row and each cell is its own inline context.
    const endsWithLine =
      quote !== null && (SINGLE_LINE_BLOCK.test(quote.rest) || isTableHeader || insideTable)
    // A deeper quote opens a block; a shallower one can be a lazy continuation.
    const startsLeafBlock =
      quote !== null && (endsWithLine || quote.depth > previousQuoteDepth || opensLeafBlock)
    if (isBoundary || previousWasBoundary || startsLeafBlock) {
      lastBlockStart = lineStart
    }
    previousWasBoundary = isBoundary || endsWithLine
    previousQuoteDepth = quoteDepth
    if (isBoundary || (!visitRun && !insideTableCells)) {
      return
    }

    let index = lineStart
    while (index < lineEnd) {
      if (insideTableCells && content[index] === '|' && !isEscapedAt(content, index, lineStart)) {
        lastBlockStart = index + 1
      }
      if (!visitRun || content[index] !== '`') {
        index += 1
        continue
      }
      const runStart = index
      index = skipMarkdownBacktickRun(content, index)
      visitRun(runStart, index - runStart, lineStart, lastBlockStart)
    }
  })
  return lastBlockStart
}

export function skipMarkdownBacktickRun(content: string, index: number): number {
  let end = index
  while (content[end] === '`') {
    end += 1
  }
  return end
}
