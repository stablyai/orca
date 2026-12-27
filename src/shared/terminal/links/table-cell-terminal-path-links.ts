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
// Twenty is a maximum: large cells use the first reach whose readings fit the limit below.
const TABLE_CELL_PATH_ROW_REACHES = [20, 10, 5, 3, 2]
const MAX_TABLE_CELL_PATH_ROWS = TABLE_CELL_PATH_ROW_REACHES[0]!
// Why: every reading is parsed while the user hovers or clicks, so this bounds that stall per row.
const MAX_TABLE_CELL_READING_CHARS = 20_000
// Why: a reading costs about this much before its text, which adds up over many tiny cells.
const TABLE_CELL_READING_BASE_CHARS = 5
// Why so few: a full row edge may or may not hide a space, so windows multiply and mixed readings
// double with every edge. Three each way cover any path of three rows, and any mix over four.
const MAX_NEAR_EDGES = 3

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

  const rowsByY = new Map<number, FramedRow | null>([[currentY, current]])
  const tableRow = (y: number): FramedRow | null => {
    let row = rowsByY.get(y)
    if (row === undefined) {
      const framed = readFramedRow(buffer, y)
      row = framed && hasSameFrames(framed, current) ? framed : null
      rowsByY.set(y, row)
    }
    return row
  }

  const cellCount = current.frameIndexes.length - 1
  const cells: CellRowPart[][] = []
  for (let cell = 0; cell < cellCount; cell++) {
    if (!cellSlice(current, cell)) {
      continue
    }
    // Why stop at a blank cell or a different border: that is where the cell's text ends
    // (a separator row such as `├──┼──┤` has no vertical border at all).
    const sameCellRow = (y: number): { row: FramedRow; slice: CellSlice } | null => {
      const row = tableRow(y)
      const slice = row && cellSlice(row, cell)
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
    cells.push(parts)
  }

  // Why every cell shrinks alike: dropping some would leave their paths without a link.
  for (const rowReach of TABLE_CELL_PATH_ROW_REACHES) {
    const readings = cells.flatMap((parts) =>
      cellReadings(
        parts.filter(({ row }) => Math.abs(row.y - currentY) < rowReach),
        currentY,
        rowReach
      )
    )
    if (readingChars(readings) <= MAX_TABLE_CELL_READING_CHARS) {
      return readings.map(cellWindowLogicalLine)
    }
  }
  // Only a row far wider than any screen gets here; its paths still link row by row.
  return []
}

type CellRowPart = {
  row: FramedRow
  text: string
  columns: number[]
  endColumn: number
  filledCell: boolean
}

function readingChars(readings: CellRowPart[][]): number {
  return readings.reduce(
    (total, parts) =>
      parts.reduce(
        (sum, part) => sum + part.text.length + 1,
        total + TABLE_CELL_READING_BASE_CHARS
      ),
    0
  )
}

/** Each reading is a run of the cell's rows; `filledCell` says which join the next with no space. */
function cellReadings(parts: CellRowPart[], currentY: number, rowReach: number): CellRowPart[][] {
  const currentIndex = parts.findIndex(({ row }) => row.y === currentY)
  // A path of n rows crosses n - 1 edges.
  const nearEdgeLimit = Math.min(MAX_NEAR_EDGES, rowReach - 1)
  const readings: CellRowPart[][] = []
  // Why several windows: a row that fills the cell joins its neighbour with no space, so
  // text before or after the path would glue onto it. A row after a space-wrapped row
  // already starts a fresh word, so a window only starts or ends at a mid-word join.
  const starts: number[] = []
  for (let index = currentIndex; index > 0 && starts.length < nearEdgeLimit; index--) {
    if (parts[index - 1]!.filledCell) {
      starts.unshift(index)
    }
  }
  starts.unshift(0)
  const ends: number[] = []
  const lastIndex = parts.length - 1
  for (let index = currentIndex; index < lastIndex && ends.length < nearEdgeLimit; index++) {
    if (parts[index]!.filledCell) {
      ends.push(index)
    }
  }
  ends.push(lastIndex)
  starts.forEach((first, startIndex) => {
    // The path this window alone can read starts no later and ends no earlier than these.
    const latestPathStart =
      startIndex + 1 < starts.length ? starts[startIndex + 1]! - 1 : currentIndex
    ends.forEach((last, endIndex) => {
      const earliestPathEnd = endIndex > 0 ? ends[endIndex - 1]! + 1 : currentIndex
      if (last > first && earliestPathEnd - latestPathStart < rowReach) {
        readings.push(parts.slice(first, last + 1))
      }
    })
  })
  // Why: a word that ends exactly at the cell's edge looks like a mid-word break. With every
  // row kept apart nothing glues together, so one reading of the whole cell covers that wrap.
  if (parts.some(({ filledCell }, index) => filledCell && index < parts.length - 1)) {
    readings.push(parts.map((part) => ({ ...part, filledCell: false })))
  }
  readings.push(...mixedJoinReadings(parts, currentIndex, nearEdgeLimit))
  return readings
}

/**
 * A path can be cut at a space on one full row and mid-word on the next. The windows above
 * join every full row and the spaced reading joins none, so read the mixes near the hovered row.
 */
function mixedJoinReadings(
  parts: CellRowPart[],
  currentIndex: number,
  nearEdgeLimit: number
): CellRowPart[][] {
  const fullEdges = parts.flatMap((part, index) =>
    part.filledCell && index < parts.length - 1 ? [index] : []
  )
  const edgesAbove = fullEdges.filter((edge) => edge < currentIndex).length
  const firstEdge = Math.max(0, edgesAbove - nearEdgeLimit)
  const endEdge = Math.min(fullEdges.length, edgesAbove + nearEdgeLimit)
  const nearEdges = fullEdges.slice(firstEdge, endEdge)
  const nearParts = parts.slice(
    firstEdge > 0 ? fullEdges[firstEdge - 1]! + 1 : 0,
    endEdge < fullEdges.length ? fullEdges[endEdge]! + 1 : parts.length
  )

  // Each mask names the near edges joined with no space. Every run of `width` near edges touches
  // the hovered row, and its all-spaced and all-joined masks are already read by the caller.
  const width = Math.min(nearEdgeLimit, nearEdges.length)
  const joinMasks = new Set<number>()
  for (let shift = 0; shift + width <= nearEdges.length; shift++) {
    for (let mask = 1; mask < (1 << width) - 1; mask++) {
      joinMasks.add(mask << shift)
    }
  }
  return [...joinMasks].map((mask) => {
    const joinedParts = nearEdges.filter((_, bit) => mask & (1 << bit)).map((edge) => parts[edge])
    return nearParts.map((part) => ({ ...part, filledCell: joinedParts.includes(part) }))
  })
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
