import {
  columns,
  fencedLines,
  fencedLineStarts,
  leadingSpace,
  lineAt,
  openingFence,
  parseListItem
} from './native-chat-markdown-lines'

const DELIMITER_CELL = /^:?-+:?$/
const OUTER_ROW = /^[ \t]*\|.*\|[ \t]*$/
// A quote, a heading or a rule ends a table, as a blank line, a list item, HTML and a fence do.
const OTHER_BLOCK = /^ {0,3}(?:>|#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/
// CommonMark's HTML blocks: what opens one, and what closes it (null: the next blank line).
const HTML_BLOCKS: readonly (readonly [RegExp, RegExp | null])[] = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![a-z]/i, />/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [
    /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i,
    null
  ]
]
// Any other tag alone on its line; unlike the ones above it cannot break into a paragraph.
const LONE_TAG =
  /^ {0,3}<\/?[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>[ \t]*$/i

function htmlOpening(line: string): readonly [RegExp, RegExp | null] | undefined {
  return HTML_BLOCKS.find(([opens]) => opens.test(line))
}

/** Cell texts of a row, without the outer pipes; a pipe after an odd run of backslashes is text. */
export function splitTableCells(line: string): string[] {
  const trimmed = line.trim()
  const cells: string[] = []
  let current = ''
  let backslashes = 0
  for (const char of trimmed.startsWith('|') ? trimmed.slice(1) : trimmed) {
    if (char === '|' && backslashes % 2 === 0) {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
    backslashes = char === '\\' ? backslashes + 1 : 0
  }
  // A closing pipe leaves nothing after it, which is not a cell.
  if (current !== '' || cells.length === 0) {
    cells.push(current.trim())
  }
  return cells
}

export function renderTableRow(cells: readonly string[]): string {
  return `| ${cells.join(' | ')} |`
}

function isDelimiterRow(line: string): boolean {
  return line.includes('|') && splitTableCells(line).every((cell) => DELIMITER_CELL.test(cell))
}

// GFM: a header starts a table only over a delimiter row with the same number of cells.
function isDelimiterFor(header: string, row: string): boolean {
  return isDelimiterRow(row) && splitTableCells(header).length === splitTableCells(row).length
}

/** Whether the line could be a header or a row: not blank, another block, or indented code. */
function canBeRow(line: string): boolean {
  return (
    line.trim() !== '' &&
    columns(leadingSpace(line)) < 4 &&
    !OTHER_BLOCK.test(line) &&
    !htmlOpening(line) &&
    !parseListItem(line) &&
    !openingFence(line)
  )
}

/** The lines above `start` that one table could hold with it, top first. */
function rowsAbove(text: string, start: number): string[] {
  const code = fencedLineStarts(text.slice(0, start))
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

/** Whether the line at `start` is part of an HTML block, where a table's shape is only HTML. */
function inHtml(text: string, start: number): boolean {
  let open: { closes: RegExp | null } | null = null
  let paragraph = false
  for (const { line, block: code } of fencedLines(text)) {
    const blank = line.text.trim() === ''
    if (open && open.closes === null && blank) {
      open = null
    }
    if (!open && !code) {
      const found = htmlOpening(line.text)
      if (found) {
        open = { closes: found[1] }
      } else if (!paragraph && LONE_TAG.test(line.text)) {
        open = { closes: null }
      }
    }
    if (line.start === start) {
      return open !== null
    }
    paragraph = !blank && !open && !code
    if (open?.closes?.test(line.text)) {
      open = null
    }
  }
  return false
}

/** Shift+Enter at the end of a table line: an empty row with the caret in its first cell, preceded
 *  by the separator row when the line is a header that has none; on an empty last row it ends the
 *  table instead. Null leaves a plain newline. */
export function tableLineBreak(text: string, caret: number) {
  const line = lineAt(text, caret)
  if (!canBeRow(line.text) || inHtml(text, line.start)) {
    return null
  }
  const above = rowsAbove(text, line.start)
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
  if (text.slice(caret, line.end).trim() !== '') {
    return null
  }
  const emptyRow = (count: number): string => indent + renderTableRow(Array<string>(count).fill(''))
  let rows: string[]
  if (delimiter !== -1) {
    rows = [emptyRow(splitTableCells(block[delimiter - 1]).length)]
  } else {
    if (!OUTER_ROW.test(line.text) || isDelimiterFor(line.text, below)) {
      return null
    }
    const count = splitTableCells(line.text).length
    const headed = OUTER_ROW.test(above.at(-1) ?? '') || isDelimiterRow(line.text)
    const separator = indent + renderTableRow(Array<string>(count).fill('---'))
    rows = headed ? [emptyRow(count)] : [separator, emptyRow(count)]
  }
  const insert = `\n${rows.join('\n')}`
  // The caret goes after the last row's "| ".
  const cell = caret + insert.length - rows.at(-1)!.length + indent.length + 2
  return {
    changes: [{ from: caret, to: line.end, text: insert }],
    selection: { start: cell, end: cell }
  }
}
