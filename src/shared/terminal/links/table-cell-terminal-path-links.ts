import {
  toWrappedLogicalLine,
  translateLineWithColumns,
  type WrappedLogicalLine,
  type WrappedLogicalRow
} from './wrapped-terminal-link-ranges'
import type { TerminalLinkBuffer } from './terminal-link-buffer'

// Why box-drawing only: an ASCII `|` is as likely a shell pipe as a table border.
const TABLE_CELL_FRAME_PATTERN = /[│┃║]/
// Why: the longest path read from a cell; scanning this far minus one each way keeps
// rows above from using up the reach below, so the path is whole from either end.
const MAX_TABLE_CELL_PATH_ROWS = 20

type FramedRow = {
  y: number
  text: string
  columns: number[]
  isWrapped: boolean
  lineLength: number
  frameIndexes: number[]
  frameColumns: number[]
}

type CellSlice = { startIndex: number; endIndex: number }

function readFramedRow(buffer: TerminalLinkBuffer, y: number): FramedRow | null {
  const line = y >= 0 ? buffer.getLine(y) : undefined
  if (!line) {
    return null
  }
  const { text, columns } = translateLineWithColumns(line)
  const frameIndexes: number[] = []
  for (let index = 0; index < text.length; index++) {
    if (TABLE_CELL_FRAME_PATTERN.test(text[index]!)) {
      frameIndexes.push(index)
    }
  }
  if (frameIndexes.length < 2) {
    return null
  }
  return {
    y,
    text,
    columns,
    isWrapped: line.isWrapped,
    lineLength: line.length,
    frameIndexes,
    frameColumns: frameIndexes.map((index) => columns[index]!)
  }
}

function hasSameFrames(left: FramedRow, right: FramedRow): boolean {
  return (
    left.frameColumns.length === right.frameColumns.length &&
    left.frameColumns.every((column, index) => right.frameColumns[index] === column)
  )
}

function cellSlice(row: FramedRow, cell: number): CellSlice | null {
  let startIndex = row.frameIndexes[cell]! + 1
  let endIndex = row.frameIndexes[cell + 1]!
  while (startIndex < endIndex && /\s/.test(row.text[startIndex]!)) {
    startIndex++
  }
  while (endIndex > startIndex && /\s/.test(row.text[endIndex - 1]!)) {
    endIndex--
  }
  return startIndex < endIndex ? { startIndex, endIndex } : null
}

/**
 * Agent TUIs (Claude Code's markdown tables among them) wrap long cell text onto
 * extra table rows, so a path in a cell continues on the next row between the same
 * borders while the row's own text runs on into the neighbouring cells.
 */
export function buildTableCellPathLogicalLineCandidates(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
): WrappedLogicalLine[] {
  const currentY = bufferLineNumber - 1
  const current = readFramedRow(buffer, currentY)
  if (!current) {
    return []
  }

  const candidates: WrappedLogicalLine[] = []
  for (let cell = 0; cell < current.frameIndexes.length - 1; cell++) {
    if (!cellSlice(current, cell)) {
      continue
    }
    // Why stop at a blank cell or a different border: that is where the cell's text ends
    // (a separator row such as `├──┼──┤` has no vertical border at all).
    const sameCellRow = (y: number): { row: FramedRow; slice: CellSlice } | null => {
      const row = readFramedRow(buffer, y)
      const slice = row && hasSameFrames(row, current) ? cellSlice(row, cell) : null
      return row && slice ? { row, slice } : null
    }
    const cellRows = [{ row: current, slice: cellSlice(current, cell)! }]
    for (let y = currentY - 1; y >= currentY - MAX_TABLE_CELL_PATH_ROWS + 1; y--) {
      const above = sameCellRow(y)
      if (!above) {
        break
      }
      cellRows.unshift(above)
    }
    for (let y = currentY + 1; y <= currentY + MAX_TABLE_CELL_PATH_ROWS - 1; y++) {
      const below = sameCellRow(y)
      if (!below) {
        break
      }
      cellRows.push(below)
    }

    const currentIndex = cellRows.findIndex(({ row }) => row === current)
    const parts = cellRows.map(({ row, slice }) => {
      const text = row.text.slice(slice.startIndex, slice.endIndex)
      const columns = row.columns.slice(slice.startIndex, slice.endIndex + 1)
      // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
      const endColumn = columns[columns.length - 1]!
      // Why: text that fills the cell up to its padding was broken mid-word; shorter
      // text was wrapped at a space, which the joined reading must keep.
      const filledCell = endColumn >= row.frameColumns[cell + 1]! - 1
      return { row, text, columns, endColumn, filledCell }
    })
    // Why several windows: a row that fills the cell joins its neighbour with no space, so
    // text before or after the path would glue onto it. A row after a space-wrapped row
    // already starts a fresh word, so a window only starts or ends at a mid-word join.
    const starts: number[] = []
    for (let index = 0; index <= currentIndex; index++) {
      if (index === 0 || parts[index - 1]!.filledCell) {
        starts.push(index)
      }
    }
    const ends: number[] = []
    for (let index = currentIndex; index < parts.length; index++) {
      if (index === parts.length - 1 || parts[index]!.filledCell) {
        ends.push(index)
      }
    }
    starts.forEach((first, startIndex) => {
      // The path this window alone can read starts no later and ends no earlier than these.
      const latestPathStart =
        startIndex + 1 < starts.length ? starts[startIndex + 1]! - 1 : currentIndex
      ends.forEach((last, endIndex) => {
        const earliestPathEnd = endIndex > 0 ? ends[endIndex - 1]! + 1 : currentIndex
        if (last > first && earliestPathEnd - latestPathStart < MAX_TABLE_CELL_PATH_ROWS) {
          candidates.push(cellWindowLogicalLine(parts.slice(first, last + 1)))
        }
      })
    })
    // Why: a word that ends exactly at the cell's edge looks like a mid-word break. With every
    // row kept apart nothing glues together, so one reading of the whole cell covers that wrap.
    if (parts.some(({ filledCell }, index) => filledCell && index < parts.length - 1)) {
      candidates.push(cellWindowLogicalLine(parts.map((part) => ({ ...part, filledCell: false }))))
    }
  }
  return candidates
}

type CellRowPart = {
  row: FramedRow
  text: string
  columns: number[]
  endColumn: number
  filledCell: boolean
}

function cellWindowLogicalLine(parts: CellRowPart[]): WrappedLogicalLine {
  let text = ''
  const rows: WrappedLogicalRow[] = parts.map((part, index) => {
    let rowText = part.text
    const columns = [...part.columns]
    if (index < parts.length - 1 && !part.filledCell) {
      rowText += ' '
      columns.push(part.endColumn + 1)
    }
    const logicalRow: WrappedLogicalRow = {
      y: part.row.y,
      text: rowText,
      sourceText: part.row.text,
      columns,
      startIndex: text.length,
      isWrapped: part.row.isWrapped,
      lineLength: part.row.lineLength
    }
    text += rowText
    return logicalRow
  })
  return { ...toWrappedLogicalLine(rows, text), rowScopedLinks: true }
}
