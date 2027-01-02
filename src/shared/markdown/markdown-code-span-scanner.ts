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
const PARAGRAPH_OR_TABLE_BREAK = new RegExp(
  `^ {0,3}(?:${HEADING_OR_BREAK}|(?:[*+-]|1[.)])[ \\t]|${HTML_BLOCK_START})`,
  'i'
)

export function interruptsParagraph(content: string): boolean {
  return (
    PARAGRAPH_OR_TABLE_BREAK.test(content) ||
    content.startsWith('>') ||
    content.startsWith('```') ||
    content.startsWith('~~~')
  )
}

function opensHtmlBlock(line: string): boolean {
  return line.trimStart().startsWith('<') && PARAGRAPH_OR_TABLE_BREAK.test(line)
}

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

const LIST_ITEM_PREFIX = /^([ \t]*(?:[-*+]|\d{1,9}[.)]))[ \t]+/
const THEMATIC_BREAK = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/

export function listItemPrefix(line: string) {
  const match = LIST_ITEM_PREFIX.exec(line)
  if (!match || THEMATIC_BREAK.test(line.trimStart())) {
    return undefined
  }
  const indent = columnWidth(match[0])
  const markerEnd = columnWidth(match[1])
  // Five or more columns of padding mean one space followed by indented code.
  const column = indent - markerEnd > 4 ? markerEnd + 1 : indent
  return { length: match[0].length, column, indent }
}

function columnWidth(prefix: string): number {
  let col = 0
  for (let i = 0; i < prefix.length; i += 1) {
    col += prefix.charCodeAt(i) === 9 ? 4 - (col % 4) : 1
  }
  return col
}

export const indentWidth = (line: string): number => columnWidth(leadingWhitespace(line))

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

/** Index backtick runs once. Link labels can reuse the same block and cell boundaries. */
export function createMarkdownCodeSpanScanner(
  content: string,
  blockStarts?: Set<number>
): MarkdownCodeSpanScanner {
  const starts: number[] = []
  const lengths: number[] = []
  // marked pairs backticks only within one leaf block, excluding blank lines, fences and new blocks.
  const blocks: number[] = []
  const escaped: boolean[] = []
  const runsByLength = new Map<number, number[]>()

  scanInlineBlocks(content, blockStarts, (runStart, runLength, lineStart, lastBlockStart) => {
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
  const html = createHtmlBlockTracker('markdown')
  const items: { depth: number; column: number }[] = []
  let depth = 0
  return (line: string, afterBoundary: boolean) => {
    let quote = splitBlockquotePrefix(line)
    const { rest } = quote
    if (html.insideBlock) {
      html.consume(rest, false)
      return null
    }
    // A blank line ends the paragraph, not the item's indentation.
    const previous = items.at(-1)
    const indent = indentWidth(previous && quote.depth > previous.depth ? line : rest)
    const content = previous && rest.trimStart()
    const canDedent =
      content &&
      (afterBoundary ||
        fence.insideFence ||
        LEAF_BLOCK_START.test(content) ||
        interruptsParagraph(content))
    let parent = previous
    while (parent && (quote.depth < parent.depth || (canDedent && indent < parent.column))) {
      items.pop()
      parent = items.at(-1)
    }
    const endsItem = parent !== previous
    const column = parent?.column ?? 0
    if (column && indent < column + 4) {
      const nested = splitBlockquotePrefix(rest.trimStart())
      quote = { depth: quote.depth + nested.depth, rest: nested.rest }
    }
    if (fence.insideFence) {
      if (!endsItem && quote.depth >= depth) {
        if (quote.depth === depth) {
          fence.consume(quote.rest)
        }
        return null
      }
      fence = createMarkdownFenceTracker()
    }
    // Only 1 can open an ordered list in the middle of a paragraph.
    const startsBlock = afterBoundary || endsItem || quote.depth !== depth
    const opensLeafBlock = (startsBlock ? LEAF_BLOCK_START : PARAGRAPH_OR_TABLE_BREAK).test(
      quote.rest
    )
    const item = opensLeafBlock ? listItemPrefix(rest) : undefined
    if (item) {
      items.push({ depth: quote.depth, column: item.column })
    }
    const inner = item ? splitBlockquotePrefix(rest.slice(item.length)) : quote
    depth = item ? quote.depth + inner.depth : quote.depth
    const text = inner.rest
    const boundary =
      html.consume(text, opensHtmlBlock(text)) ||
      BLANK_LINE.test(text) ||
      (afterBoundary && INDENTED_CODE.test(quote.rest)) ||
      HEADING_OR_BREAK_LINE.test(text) ||
      fence.consume(text)
    return boundary ? null : { depth, rest: quote.rest, opensLeafBlock }
  }
}

// Only containers can carry context across a blank line in the preceding prose.
export function markdownScanStart(content: string, before: number): number {
  const container = content.search(/^ {0,3}(?:[<>+*-]|\d{1,9}[.)]|`{3}|~{3})/m)
  const limit = container === -1 ? before : Math.min(before, container)
  const blank = content.includes('\r\n') ? '\n\r\n' : '\n\n'
  const start = content.lastIndexOf(blank, limit - blank.length)
  return start === -1 || limit < blank.length ? 0 : start + blank.length
}

export function lastMarkdownInlineBlockStart(content: string): number {
  const start = markdownScanStart(content, content.length)
  return start + scanInlineBlocks(content.slice(start))
}

/** Offsets where inline content such as a link cannot continue from the text before. */
export function getMarkdownInlineBlockStarts(content: string): ReadonlySet<number> {
  const starts = new Set<number>()
  scanInlineBlocks(content, starts)
  return starts
}

function scanInlineBlocks(
  content: string,
  blockStarts?: Set<number>,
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
    const quote: { depth: number; rest: string; opensLeafBlock?: boolean } | null = readLine(
      line,
      previousWasBoundary
    )
    const isBoundary = quote === null
    if (isBoundary) {
      insideTable = false
    }
    const quoteDepth = quote ? quote.depth : previousQuoteDepth
    const isDelimiterRow = quote !== null && TABLE_DELIMITER_ROW.test(quote.rest)
    const delimiter =
      quote !== null && !isDelimiterRow ? findTableDelimiterAhead(content, nextLineStart) : null
    const isTableHeader = delimiter !== null
    const opensLeafBlock =
      quote !== null && (quote.opensLeafBlock ?? LEAF_BLOCK_START.test(quote.rest))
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
      lastBlockStart = !visitRun && quote ? lineEnd - quote.rest.length : lineStart
      blockStarts?.add(lastBlockStart)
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
        blockStarts?.add(lastBlockStart)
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
