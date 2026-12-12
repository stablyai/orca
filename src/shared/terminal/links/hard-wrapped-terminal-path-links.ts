import {
  canStartHardWrappedPath,
  getHardWrappedPathPrefix,
  getHardWrappedPathSuffix,
  isHardWrappedPathContinuation,
  isHardWrappedPathFragment,
  isIncompleteHardWrappedPathStart,
  withHardWrappedLineHashFragment,
  type HardWrappedPathFragmentRow
} from './hard-wrapped-terminal-path-fragments'
import {
  toWrappedLogicalLine,
  translateLineWithColumns,
  type WrappedLogicalLine,
  type WrappedLogicalRow
} from './wrapped-terminal-link-ranges'
import type { TerminalLinkBuffer, TerminalLinkBufferLine } from './terminal-link-buffer'

// Why: hover builds a candidate for each start row and end row, so a listing of full paths
// costs rows² parses and host checks. 8 rows still fit a 320-char path in a 40-column pane.
const MAX_HARD_WRAPPED_PATH_ROWS = 8

function trimHardWrappedPathRow(line: TerminalLinkBufferLine): HardWrappedPathFragmentRow | null {
  const translated = translateLineWithColumns(line)
  const startIndex = translated.text.search(/\S/)
  if (startIndex === -1) {
    return null
  }

  let endIndex = translated.text.length
  while (endIndex > startIndex && /\s/.test(translated.text[endIndex - 1])) {
    endIndex--
  }

  return {
    text: translated.text.slice(startIndex, endIndex),
    sourceText: translated.text,
    columns: translated.columns.slice(startIndex, endIndex + 1),
    isWrapped: line.isWrapped,
    lineLength: line.length
  }
}

function toWrappedLogicalRow(
  row: HardWrappedPathFragmentRow,
  y: number,
  startIndex: number
): WrappedLogicalRow {
  return {
    y,
    text: row.text,
    sourceText: row.sourceText,
    columns: row.columns,
    startIndex,
    isWrapped: row.isWrapped,
    lineLength: row.lineLength
  }
}

export function buildHardWrappedPathLogicalLineCandidates(
  buffer: TerminalLinkBuffer,
  bufferLineNumber: number,
  maxRows = MAX_HARD_WRAPPED_PATH_ROWS
): WrappedLogicalLine[] {
  // Why: agent TUIs may hard-wrap long paths into separate terminal rows, so
  // xterm's isWrapped metadata is absent even though the visible path continues.
  const currentY = bufferLineNumber - 1
  if (!buffer.getLine(currentY)) {
    return []
  }

  const minY = Math.max(0, currentY - maxRows + 1)
  const candidates: WrappedLogicalLine[] = []
  // Why: every start re-reads the rows below it; translate each row once per hover.
  const trimmedRows = new Map<number, HardWrappedPathFragmentRow | null>()
  const getTrimmedRow = (y: number): HardWrappedPathFragmentRow | null => {
    if (!trimmedRows.has(y)) {
      const line = buffer.getLine(y)
      trimmedRows.set(y, line ? trimHardWrappedPathRow(line) : null)
    }
    return trimmedRows.get(y) ?? null
  }
  for (let startY = currentY; startY >= minY; startY--) {
    // Why: an earlier start must continue through every row above the hovered one,
    // so a blank or non-path row there ends the walk back (as the HTTP joiner does).
    const rowBelow = startY < currentY - 1 ? getTrimmedRow(startY + 1) : null
    if (startY < currentY - 1 && (!rowBelow || !isHardWrappedPathContinuation(rowBelow.text))) {
      break
    }
    const start = getTrimmedRow(startY)
    if (!start) {
      continue
    }
    const canStartWholeRow = canStartHardWrappedPath(start.text)
    const startSuffix = getHardWrappedPathSuffix(start)
    const canStartBoundary = Boolean(
      startSuffix &&
      (canStartHardWrappedPath(startSuffix.text) ||
        isIncompleteHardWrappedPathStart(startSuffix.text))
    )
    // Why: hover calls this for every terminal row; reject non-path starts
    // before translating their possible continuation rows.
    if (!canStartWholeRow && !canStartBoundary) {
      continue
    }

    const sourceRows: { row: HardWrappedPathFragmentRow; y: number }[] = [{ row: start, y: startY }]
    for (let rowY = startY + 1; rowY < startY + maxRows; rowY++) {
      const row = getTrimmedRow(rowY)
      if (!row) {
        break
      }
      sourceRows.push({ row, y: rowY })
      if (!isHardWrappedPathContinuation(row.text)) {
        break
      }
    }

    let lastWholeCandidateText: string | null = null
    if (canStartWholeRow) {
      let text = ''
      const rows: WrappedLogicalRow[] = []
      for (const sourceRow of sourceRows) {
        if (sourceRow.y > startY && !isHardWrappedPathFragment(sourceRow.row.text)) {
          break
        }
        rows.push(toWrappedLogicalRow(sourceRow.row, sourceRow.y, text.length))
        text += sourceRow.row.text
        if (sourceRow.y >= currentY) {
          candidates.push(toWrappedLogicalLine(rows, text))
          lastWholeCandidateText = text
        }
      }
    }

    if (!startSuffix || !canStartBoundary) {
      continue
    }
    let boundaryText = startSuffix.text
    const boundaryRows = [toWrappedLogicalRow(startSuffix, startY, 0)]
    let reachedMixedContinuation = false
    for (let rowIndex = 1; rowIndex < sourceRows.length; rowIndex++) {
      const sourceRow = sourceRows[rowIndex]
      if (isHardWrappedPathContinuation(sourceRow.row.text)) {
        boundaryRows.push(toWrappedLogicalRow(sourceRow.row, sourceRow.y, boundaryText.length))
        boundaryText += sourceRow.row.text
        continue
      }

      reachedMixedContinuation = true
      const finalPrefix = getHardWrappedPathPrefix(sourceRow.row)
      if (finalPrefix && finalPrefix.text.length < sourceRow.row.text.length) {
        const canClosePath = canStartHardWrappedPath(boundaryText + finalPrefix.text)
        // Why: `#` ends a wrapped path's rows (`on.tsx#anchor`), but a closing `#L10` is still the path's line.
        const nextLine = buffer.getLine(sourceRow.y + 1)
        const closingRow = withHardWrappedLineHashFragment(sourceRow.row, finalPrefix, nextLine)
        boundaryRows.push(toWrappedLogicalRow(closingRow, sourceRow.y, boundaryText.length))
        boundaryText += closingRow.text
        if (sourceRow.y >= currentY && canClosePath) {
          // Why: only the first mixed continuation can close a hard-wrapped path;
          // emitting more boundary combinations can merge sibling links.
          candidates.push(toWrappedLogicalLine(boundaryRows, boundaryText))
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
