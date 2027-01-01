import { GIT_NUMSTAT_PREFIX } from './terminal-git-brace-rename-links'
import { TERMINAL_LINE_HASH_FRAGMENT } from './terminal-file-url-target'
import { detectQuotedSpacedPathRanges } from './terminal-spaced-path-candidates'
import {
  canStartHardWrappedPath,
  getHardWrappedPathPrefix,
  getHardWrappedPathSuffix,
  hardWrappedFragmentText,
  isClosedPathWrapper,
  isFileListing,
  isHardWrappedPathContinuation,
  isHardWrappedPathFragment,
  isIncompleteHardWrappedPathStart,
  sliceHardWrappedPathFragmentRow,
  type HardWrappedPathFragmentRow
} from './hard-wrapped-terminal-path-fragments'
import type {
  TerminalLinkBuffer,
  TerminalLinkBufferLine,
  TerminalLinkBufferRange
} from './terminal-link-buffer'

type WrappedLogicalRow = HardWrappedPathFragmentRow & {
  y: number
  startIndex: number
}

export type WrappedLogicalLine = {
  text: string
  rows: WrappedLogicalRow[]
  fingerprint: string
  numstatEnd?: number
  // Where a path joined from hard-wrapped rows ends; the text after it only gives the path's line.
  joinedPathEnd?: number
  // xterm treats a multiline range as covering the blank tail of its first row.
  linkRangeRow?: number
}

const MAX_SOFT_WRAPPED_LINK_ROWS = 200
const MAX_SOFT_WRAPPED_LINK_CHARS = 20_000
const NOT_A_LINE_AFTER_PATH_PATTERN = /^(?:["']:\d|\]?[([])/
const WHOLE_LINE_HASH_PATTERN = new RegExp(`^(?:${TERMINAL_LINE_HASH_FRAGMENT})$`, 'u')
const PATH_OPEN_QUOTE_PATTERN = /["'“‘]/

function translateLineWithCells(
  line: TerminalLinkBufferLine
): { text: string; columns: number[] } | null {
  let text = ''
  const columns: number[] = []
  let endColumn = 0

  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell?.(x)
    if (!cell?.getWidth || !cell.getChars) {
      return null
    }

    const width = cell.getWidth()
    if (width === 0) {
      continue
    }

    const chars = cell.getChars() || ' '
    text += chars
    for (let i = 0; i < chars.length; i++) {
      columns.push(x)
    }
    endColumn = x + Math.max(width, 1)
  }

  columns.push(endColumn)
  return { text, columns }
}

export function translateLineWithColumns(line: TerminalLinkBufferLine): {
  text: string
  columns: number[]
} {
  const columns: number[] = []
  const text = line.translateToString(false, 0, undefined, columns)

  if (columns.length === text.length + 1) {
    return { text, columns }
  }

  const cellTranslation = translateLineWithCells(line)
  if (cellTranslation) {
    return cellTranslation
  }

  return {
    text,
    columns: Array.from({ length: text.length + 1 }, (_value, index) => index)
  }
}

function toPathFragmentRow(line: TerminalLinkBufferLine): HardWrappedPathFragmentRow {
  const { text, columns } = translateLineWithColumns(line)
  return { text, sourceText: text, columns, isWrapped: line.isWrapped, lineLength: line.length }
}

function trimHardWrappedPathRow(line: TerminalLinkBufferLine): HardWrappedPathFragmentRow | null {
  const row = toPathFragmentRow(line)
  const startIndex = row.text.search(/\S/)
  return startIndex === -1
    ? null
    : sliceHardWrappedPathFragmentRow(row, startIndex, row.text.trimEnd().length)
}

function printedEndColumn(row: HardWrappedPathFragmentRow): number {
  return row.columns[row.text.trimEnd().length]
}

/** A joined path's closing row with the text after the path, where tools print the line (`", line 12`, `#L10`). */
function closingRowsWithLine(
  buffer: TerminalLinkBuffer,
  closing: { row: HardWrappedPathFragmentRow; y: number },
  prefix: HardWrappedPathFragmentRow,
  previousRow: HardWrappedPathFragmentRow
): HardWrappedPathFragmentRow[] {
  const line = buffer.getLine(closing.y)
  const softWrappedLine = buffer.getLine(closing.y + 1)
  let rows = [closing.row]
  if (line && softWrappedLine?.isWrapped) {
    // Why: a soft wrap can split the line text at a space (`", line ` + `339`), so keep the row's end.
    const row = toPathFragmentRow(line)
    rows = [
      sliceHardWrappedPathFragmentRow(row, row.text.search(/\S/), row.text.length),
      toPathFragmentRow(softWrappedLine)
    ]
  }
  const text = rows.map((row) => row.text).join('')
  const textAfterPath = text.slice(prefix.text.length)
  // Why: a compact JSON value (`{"src/a.ts":95}`), a Markdown target (`[src/a.ts](url)`) or a tag (`src/a.ts[error]`) would read as a line or more path.
  if (NOT_A_LINE_AFTER_PATH_PATTERN.test(textAfterPath)) {
    return [prefix]
  }
  const nextLine = buffer.getLine(closing.y + rows.length)
  const [lastRow] = rows.slice(-1)
  let remaining = text.length
  if (nextLine?.isWrapped) {
    remaining = text.search(/\d*$/)
  } else if (
    // Why: a hard wrap may cut the last number (`line 33` + `9`), but not a whole `#L10` or a row that ends before the path's rows.
    nextLine &&
    !WHOLE_LINE_HASH_PATTERN.test(textAfterPath.trimEnd()) &&
    (lastRow.isWrapped || printedEndColumn(lastRow) >= printedEndColumn(previousRow)) &&
    /^\s*\d/.test(nextLine.translateToString(true))
  ) {
    remaining = text.trimEnd().search(/\d*$/)
  }
  const kept: HardWrappedPathFragmentRow[] = []
  for (const row of rows) {
    if (remaining > 0) {
      kept.push(sliceHardWrappedPathFragmentRow(row, 0, Math.min(remaining, row.text.length)))
    }
    remaining -= row.text.length
  }
  return kept
}

function toWrappedLogicalRow(
  row: HardWrappedPathFragmentRow,
  y: number,
  startIndex: number
): WrappedLogicalRow {
  return { ...row, y, startIndex }
}

function getWrappedRowsFingerprint(rows: WrappedLogicalRow[]): string {
  return rows
    .map(
      (row) => `${row.y}:${row.isWrapped ? 1 : 0}:${row.lineLength}:${row.sourceText}\0${row.text}`
    )
    .join('\n')
}

export function toWrappedLogicalLine(rows: WrappedLogicalRow[], text: string): WrappedLogicalLine {
  return { text, rows: [...rows], fingerprint: getWrappedRowsFingerprint(rows) }
}

export function buildWrappedLogicalLine(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number
): WrappedLogicalLine | null {
  const y = bufferLineNumber - 1
  if (!buffer.getLine(y)) {
    return null
  }

  let startY = y
  let rowCount = 1
  while (startY > 0 && buffer.getLine(startY)?.isWrapped) {
    if (rowCount >= MAX_SOFT_WRAPPED_LINK_ROWS) {
      return null
    }
    startY--
    rowCount++
  }

  let endY = y
  while (buffer.getLine(endY + 1)?.isWrapped) {
    if (rowCount >= MAX_SOFT_WRAPPED_LINK_ROWS) {
      return null
    }
    endY++
    rowCount++
  }

  let text = ''
  const rows: WrappedLogicalRow[] = []
  for (let rowY = startY; rowY <= endY; rowY++) {
    const line = buffer.getLine(rowY)
    if (!line) {
      return null
    }
    const { text: sourceText, columns } = translateLineWithColumns(line)
    const nextLine = rowY < endY ? buffer.getLine(rowY + 1) : undefined
    // A wide glyph moved to the next row leaves an empty cell; an erased cell looks the same but is a real gap.
    const trim =
      sourceText.endsWith(' ') &&
      nextLine?.getCell?.(0)?.getWidth?.() === 2 &&
      line.getCell?.(line.length - 1)?.getChars?.() === ''
    const rowText = trim ? sourceText.slice(0, -1) : sourceText
    // Why: terminal hover runs on the renderer interaction path; enormous
    // no-newline blobs are not useful file links and can freeze the window.
    if (text.length + rowText.length > MAX_SOFT_WRAPPED_LINK_CHARS) {
      return null
    }
    rows.push({
      y: rowY,
      text: rowText,
      sourceText,
      columns: trim ? columns.slice(0, -1) : columns,
      startIndex: text.length,
      isWrapped: line.isWrapped,
      lineLength: line.length
    })
    text += rowText
  }

  const logicalLine = toWrappedLogicalLine(rows, text)
  if (text.endsWith(' ') && GIT_NUMSTAT_PREFIX.test(text)) {
    // xterm trims unused cells but keeps spaces written by Git. An erased continuation
    // can still be marked wrapped, so use the last row that actually has content.
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      const line = buffer.getLine(row.y)
      const printed = line?.getCell ? line.translateToString(true) : row.text.trimEnd()
      if (printed) {
        logicalLine.numstatEnd = row.startIndex + printed.length
        // Changing a blank cell to a printed space leaves the untrimmed text identical.
        logicalLine.fingerprint += `\0${logicalLine.numstatEnd}`
        break
      }
    }
  }
  return logicalLine
}

function hasQuoteAndOnePrintedTrailingSpace(
  line: TerminalLinkBufferLine | undefined,
  row: HardWrappedPathFragmentRow
): boolean {
  const spaceColumn = row.columns[row.text.length]
  return (
    PATH_OPEN_QUOTE_PATTERN.test(row.text) &&
    line?.getCell?.(spaceColumn)?.getChars?.() === ' ' &&
    line.getCell(spaceColumn + 1)?.getChars?.() !== ' '
  )
}

/** The first two rows joined by the space printed at the break, when a quoted path spans it. */
function joinQuotedPathAtPrintedSpace(
  sourceRows: { row: HardWrappedPathFragmentRow; y: number }[]
): WrappedLogicalLine | null {
  const [start, next] = sourceRows
  if (!next || next.row.isWrapped) {
    return null
  }
  const firstText = `${start.row.text} `
  const text = firstText + next.row.text
  const spansBreak = detectQuotedSpacedPathRanges(text).some(
    ({ startIndex, endIndex }) => startIndex < start.row.text.length && endIndex > firstText.length
  )
  if (!spansBreak) {
    return null
  }
  const spaceColumn = start.row.columns[start.row.text.length]
  const first = {
    ...start.row,
    text: firstText,
    columns: [...start.row.columns, spaceColumn + 1]
  }
  return toWrappedLogicalLine(
    [
      toWrappedLogicalRow(first, start.y, 0),
      toWrappedLogicalRow(next.row, next.y, firstText.length)
    ],
    text
  )
}

export function buildHardWrappedPathLogicalLineCandidates(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number,
  maxRows = 20
): WrappedLogicalLine[] {
  // Why: agent TUIs may hard-wrap long paths into separate terminal rows, so
  // xterm's isWrapped metadata is absent even though the visible path continues.
  const currentY = bufferLineNumber - 1
  if (!buffer.getLine(currentY)) {
    return []
  }

  const minY = Math.max(0, currentY - maxRows + 1)
  const candidates: WrappedLogicalLine[] = []
  for (let startY = currentY; startY >= minY; startY--) {
    const startLine = buffer.getLine(startY)
    const start = startLine ? trimHardWrappedPathRow(startLine) : null
    if (!start || isClosedPathWrapper(start.text)) {
      continue
    }
    const canStartWholeRow = canStartHardWrappedPath(start.text)
    const startSuffix = getHardWrappedPathSuffix(start)
    const canStartSpacedPath =
      startY >= currentY - 1 && hasQuoteAndOnePrintedTrailingSpace(startLine, start)
    // Why: hover calls this for every terminal row; reject non-path starts
    // before translating their possible continuation rows.
    if (!canStartWholeRow && !startSuffix && !canStartSpacedPath) {
      continue
    }

    const sourceRows = [{ row: start, y: startY, fragmentText: start.text }]
    const rowLimit = canStartWholeRow || startSuffix ? maxRows : Math.min(maxRows, 2)
    let previous = start.text
    for (let rowY = startY + 1; rowY < startY + rowLimit && !isFileListing(sourceRows); rowY++) {
      const line = buffer.getLine(rowY)
      const row = line ? trimHardWrappedPathRow(line) : null
      if (!row) {
        break
      }
      const fragmentText = hardWrappedFragmentText(previous, row.text)
      previous = row.text
      sourceRows.push({ row, y: rowY, fragmentText })
      if (!isHardWrappedPathContinuation(fragmentText)) {
        break
      }
    }

    const spacedPath = canStartSpacedPath && joinQuotedPathAtPrintedSpace(sourceRows)
    // Keep the existing join too, since TUIs can print padding after a path fragment.
    if (spacedPath) {
      candidates.push({ ...spacedPath, linkRangeRow: bufferLineNumber })
    }

    let lastWholeCandidateText: string | null = null
    if (canStartWholeRow) {
      let text = ''
      const rows: WrappedLogicalRow[] = []
      for (const sourceRow of sourceRows) {
        if (sourceRow.y > startY && !isHardWrappedPathFragment(sourceRow.fragmentText)) {
          break
        }
        rows.push(toWrappedLogicalRow(sourceRow.row, sourceRow.y, text.length))
        text += sourceRow.row.text
        if (sourceRow.y >= currentY) {
          candidates.push(toWrappedLogicalLine(rows, text))
          lastWholeCandidateText = text
        }
        if (isClosedPathWrapper(text)) {
          break
        }
      }
    }

    if (!startSuffix) {
      continue
    }
    let boundaryText = startSuffix.text
    const boundaryRows = [toWrappedLogicalRow(startSuffix, startY, 0)]
    let reachedMixedContinuation = false
    for (let rowIndex = 1; rowIndex < sourceRows.length; rowIndex++) {
      const sourceRow = sourceRows[rowIndex]
      if (isHardWrappedPathContinuation(sourceRow.fragmentText)) {
        boundaryRows.push(toWrappedLogicalRow(sourceRow.row, sourceRow.y, boundaryText.length))
        boundaryText += sourceRow.row.text
        if (isClosedPathWrapper(boundaryText)) {
          break
        }
        continue
      }

      reachedMixedContinuation = true
      const finalPrefix = getHardWrappedPathPrefix(sourceRow.row, sourceRow.fragmentText)
      if (finalPrefix && finalPrefix.text.length < sourceRow.row.text.length) {
        const joinedPath = boundaryText + finalPrefix.text
        // Why: `#` ends a wrapped path's rows (`on.tsx#anchor`), but the text after it can still name the path's line.
        const closingRows = closingRowsWithLine(
          buffer,
          sourceRow,
          finalPrefix,
          sourceRows[rowIndex - 1].row
        )
        for (const [offset, row] of closingRows.entries()) {
          boundaryRows.push(toWrappedLogicalRow(row, sourceRow.y + offset, boundaryText.length))
          boundaryText += row.text
        }
        if (sourceRow.y >= currentY && canStartHardWrappedPath(joinedPath)) {
          // Why: only the first mixed continuation can close a hard-wrapped path;
          // emitting more boundary combinations can merge sibling links.
          const closed = toWrappedLogicalLine(boundaryRows, boundaryText)
          candidates.push({
            ...closed,
            joinedPathEnd: joinedPath.length,
            // A soft-wrapped line of the same rows also offers the links after the path.
            fingerprint: `${closed.fingerprint}\0${joinedPath.length}`
          })
        }
      }
      break
    }

    // oxlint-disable-next-line unicorn/prefer-at -- the phone's terminal WebView (Chrome 74) has no Array#at
    const lastBoundaryRow = boundaryRows[boundaryRows.length - 1]
    if (
      !reachedMixedContinuation &&
      isIncompleteHardWrappedPathStart(startSuffix.text) &&
      boundaryRows.length >= 2 &&
      lastBoundaryRow.y >= currentY &&
      canStartHardWrappedPath(boundaryText) &&
      lastWholeCandidateText !== boundaryText
    ) {
      candidates.push(toWrappedLogicalLine(boundaryRows, boundaryText))
    }
  }

  return candidates.sort((left, right) => right.rows.length - left.rows.length)
}

function mapLogicalIndexToBufferPosition(
  rows: WrappedLogicalRow[],
  index: number,
  bias: 'start' | 'end'
): { x: number; y: number } | null {
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex]
    const rowStart = row.startIndex
    const rowEnd = rowStart + row.text.length
    const isTarget =
      bias === 'start'
        ? index < rowEnd || (index === rowEnd && rowIndex === rows.length - 1)
        : index <= rowEnd && (index > rowStart || rowIndex === 0)

    if (!isTarget) {
      continue
    }

    const localIndex = Math.max(0, Math.min(index - rowStart, row.columns.length - 1))
    const column = row.columns[localIndex] ?? localIndex
    return { x: column, y: row.y + 1 }
  }

  return null
}

export function rangeForParsedFileLink(
  logicalLine: WrappedLogicalLine,
  startIndex: number,
  endIndex: number
): TerminalLinkBufferRange | null {
  let { rows } = logicalLine
  // A caller that already supplied one row has selected its own range.
  if (logicalLine.linkRangeRow !== undefined && rows.length > 1) {
    const row = rows.find(({ y }) => y + 1 === logicalLine.linkRangeRow)
    if (!row) {
      return null
    }
    startIndex = Math.max(startIndex, row.startIndex)
    endIndex = Math.min(endIndex, row.startIndex + row.text.length)
    if (startIndex >= endIndex) {
      return null
    }
    rows = [row]
  }
  const start = mapLogicalIndexToBufferPosition(rows, startIndex, 'start')
  const end = mapLogicalIndexToBufferPosition(rows, endIndex, 'end')
  if (!start || !end) {
    return null
  }

  return {
    // Why: xterm's link hit-test uses 1-based inclusive coordinates, while
    // parsed file links use zero-based half-open string indexes.
    start: { x: start.x + 1, y: start.y },
    end: { x: end.x, y: end.y }
  }
}
