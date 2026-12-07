import { htmlOpening, LONE_TAG } from './native-chat-markdown-html'
import type { MarkdownStructure } from './native-chat-markdown-structure'
import {
  columns,
  fencedLineStarts,
  leadingSpace,
  lineAt,
  openingFence,
  parseListItem
} from './native-chat-markdown-lines'

/** Markdown trims spaces and tabs only; a no-break space is text. */
export function trimSpace(text: string): string {
  return text.replace(/^[ \t]+|[ \t]+$/g, '')
}

const DELIMITER_CELL = /^:?-+:?$/
const OUTER_ROW = /^[ \t]*\|.*\|[ \t]*$/
const BARE_MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]*$/
// A quote, a heading or a rule ends a table, as a blank line, a list item, HTML and a fence do.
const OTHER_BLOCK = /^ {0,3}(?:>|#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/

/** Cell texts of a row, without the outer pipes; a pipe after an odd run of backslashes is text. */
export function splitTableCells(line: string): string[] {
  const trimmed = trimSpace(line)
  const cells: string[] = []
  let current = ''
  let backslashes = 0
  for (const char of trimmed.startsWith('|') ? trimmed.slice(1) : trimmed) {
    if (char === '|' && backslashes % 2 === 0) {
      cells.push(trimSpace(current))
      current = ''
    } else {
      current += char
    }
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  // A closing pipe leaves nothing after it, which is not a cell.
  if (current !== '' || cells.length === 0) {
    cells.push(trimSpace(current))
  }
  return cells
}

export function renderTableRow(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`
}

// A one-column delimiter row needs no pipe when it has a colon; `---` alone underlines a heading.
function isDelimiterRow(line: string): boolean {
  return (
    (line.includes('|') || line.includes(':')) &&
    splitTableCells(line).every((cell) => DELIMITER_CELL.test(cell))
  )
}

// GFM: a header starts a table only over a delimiter row with the same number of cells.
function isDelimiterFor(header: string, row: string): boolean {
  return isDelimiterRow(row) && splitTableCells(header).length === splitTableCells(row).length
}

/** Whether the line could be a header or a row: not blank, another block, or indented code. */
function canBeRow(line: string): boolean {
  return (
    trimSpace(line) !== '' &&
    columns(leadingSpace(line)) < 4 &&
    !OTHER_BLOCK.test(line) &&
    !htmlOpening(line) &&
    // A lone tag cannot break into a paragraph, but it does end a table.
    !LONE_TAG.test(line) &&
    !parseListItem(line) &&
    // A marker with nothing after it is an empty list item, which ends a table as well.
    !BARE_MARKER.test(line) &&
    !openingFence(line)
  )
}

/** The lines above `start` that one table could hold with it, top first. */
function rowsAbove(text: string, start: number, structure: MarkdownStructure): string[] {
  // A fence inside HTML is HTML text, so the lines after it are no code.
  const code = fencedLineStarts(
    text.slice(0, start),
    (line) => !structure.inHtmlBlock(text, line.start)
  )
  const rows: string[] = []
  for (let from = start; from > 0;) {
    const above = lineAt(text, from - 1)
    if (code.has(above.start) || !canBeRow(above.text)) {
      break
    }
    rows.unshift(above.text)
    from = above.start
  }
  return rows
}

/** Shift+Enter at the end of a table line: an empty row with the caret in its first cell, preceded
 *  by the separator row when the line is a header that has none; on an empty last row it ends the
 *  table instead. Null leaves a plain newline. */
export function tableLineBreak(text: string, caret: number, structure: MarkdownStructure) {
  const line = lineAt(text, caret)
  if (
    !canBeRow(line.text) ||
    structure.inHtmlBlock(text, line.start) ||
    structure.inCodeSpan(text, line.start)
  ) {
    return null
  }
  const above = rowsAbove(text, line.start, structure)
  // Right under a quote's or a list item's text, the lines go on with that paragraph lazily, and a
  // table cannot start there.
  const top = above.reduce((from) => lineAt(text, from - 1).start, line.start)
  const holder = top > 0 ? lineAt(text, top - 1).text : ''
  const item = parseListItem(holder)
  if (/^ {0,3}>/.test(holder) || (item && trimSpace(holder.slice(item.contentStart)) !== '')) {
    return null
  }
  const block = [...above, line.text]
  const delimiter = block.findIndex((row, at) => at > 0 && isDelimiterFor(block[at - 1], row))
  const indent = leadingSpace(line.text)
  const below = line.end < text.length ? lineAt(text, line.end + 1).text : ''
  const empty = splitTableCells(line.text).every((cell) => cell === '')
  if (delimiter !== -1 && empty && !canBeRow(below)) {
    // A blank line stays between, or the next text typed would be a row of the table.
    const insert = `\n${indent}`
    const after = line.start + insert.length
    return {
      changes: [{ from: line.start, to: line.end, text: insert }],
      selection: { start: after, end: after }
    }
  }
  if (trimSpace(text.slice(caret, line.end)) !== '') {
    return null
  }
  const emptyRow = (count: number): string => indent + renderTableRow(Array<string>(count).fill(''))
  let rows: string[]
  if (delimiter !== -1) {
    rows = [emptyRow(splitTableCells(block[delimiter - 1]).length)]
  } else {
    // Only a lone header gets a table made under it. Pipe rows with no matching delimiter row, or
    // a delimiter row whose header has another cell count, are no table, and none is guessed.
    if (
      !OUTER_ROW.test(line.text) ||
      isDelimiterRow(below) ||
      isDelimiterRow(line.text) ||
      OUTER_ROW.test(above.at(-1) ?? '')
    ) {
      return null
    }
    const count = splitTableCells(line.text).length
    const separator = indent + renderTableRow(Array<string>(count).fill('---'))
    rows = [separator, emptyRow(count)]
  }
  const insert = `\n${rows.join('\n')}`
  // The caret goes after the last row's "| ".
  const cell = caret + insert.length - rows.at(-1)!.length + indent.length + 2
  return {
    changes: [{ from: caret, to: line.end, text: insert }],
    selection: { start: cell, end: cell }
  }
}
