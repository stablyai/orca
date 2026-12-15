import type { MutableGridCell, TerminalGridLine, TerminalGridSnapshot } from './contracts'
import { MAX_VERTICAL_SHIFT } from './policy'
import {
  captureRowBaseline,
  createRowSimState,
  resolveCellCharForRow,
  sameGridShape,
  type ConfirmedAnchor,
  type RowBaseline,
  type RowSimState
} from './row-ops'
import { isLiveRowUnchangedFromBaseline } from './row-reconcile'

const IDLE_ANCHOR_CONTEXT_ROWS = 2

export type IdleAnchor = ConfirmedAnchor & {
  readonly baseY: number
  readonly prefix: readonly string[]
  readonly contextRows: readonly string[]
}

export function hasValidGridCoords(grid: TerminalGridSnapshot): boolean {
  return (
    grid.showCursor &&
    Number.isFinite(grid.cols) &&
    Number.isFinite(grid.rows) &&
    Number.isFinite(grid.baseY) &&
    Number.isFinite(grid.cursorX) &&
    Number.isFinite(grid.cursorY) &&
    grid.cols > 0 &&
    grid.rows > 0 &&
    grid.baseY >= 0 &&
    grid.cursorX >= 0 &&
    grid.cursorX <= grid.cols &&
    grid.cursorY >= 0 &&
    grid.cursorY < grid.rows
  )
}

function readTrimmedRowSignature(
  line: TerminalGridLine,
  cols: number,
  scratch: MutableGridCell
): string {
  let out = ''
  let pendingSpaces = 0
  for (let col = 0; col < cols; col += 1) {
    const ch = line.readCell(col, scratch) ? resolveCellCharForRow(scratch, col, cols) : ' '
    if (ch === ' ') {
      pendingSpaces += 1
    } else {
      if (pendingSpaces > 0) {
        out += ' '.repeat(pendingSpaces)
        pendingSpaces = 0
      }
      out += ch
    }
  }
  return out
}

export function captureContextRows(grid: TerminalGridSnapshot): readonly string[] | null {
  if (!hasValidGridCoords(grid)) {
    return null
  }
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  const rows: string[] = []
  const aboveCount = Math.min(IDLE_ANCHOR_CONTEXT_ROWS, grid.cursorY)
  for (let offset = 1; offset <= aboveCount; offset += 1) {
    const aboveLine = grid.getLine(grid.baseY + grid.cursorY - offset)
    if (!aboveLine) {
      return null
    }
    rows.push(readTrimmedRowSignature(aboveLine, grid.cols, scratch))
  }
  return rows
}

export function matchesContextRows(
  grid: TerminalGridSnapshot,
  expected: readonly string[]
): boolean {
  if (
    !hasValidGridCoords(grid) ||
    Math.min(IDLE_ANCHOR_CONTEXT_ROWS, grid.cursorY) !== expected.length
  ) {
    return false
  }
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  for (let offset = 1; offset <= expected.length; offset += 1) {
    const aboveLine = grid.getLine(grid.baseY + grid.cursorY - offset)
    if (
      !aboveLine ||
      readTrimmedRowSignature(aboveLine, grid.cols, scratch) !== expected[offset - 1]
    ) {
      return false
    }
  }
  return true
}

export function captureIdleAnchor(
  grid: TerminalGridSnapshot,
  contextRows: readonly string[]
): IdleAnchor | null {
  if (!hasValidGridCoords(grid)) {
    return null
  }
  const line = grid.getLine(grid.baseY + grid.cursorY)
  if (!line) {
    return null
  }
  const end = Math.min(grid.cursorX, grid.cols)
  const prefix: string[] = []
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  for (let col = 0; col < end; col += 1) {
    prefix.push(
      line.readCell(col, scratch) ? resolveCellCharForRow(scratch, col, grid.cursorX) : ' '
    )
  }
  return {
    bufferType: grid.bufferType,
    cols: grid.cols,
    rows: grid.rows,
    baseY: grid.baseY,
    cursorX: grid.cursorX,
    cursorY: grid.cursorY,
    prefix,
    contextRows
  }
}

export function matchesIdleAnchor(grid: TerminalGridSnapshot, anchor: IdleAnchor): boolean {
  if (
    !hasValidGridCoords(grid) ||
    !sameGridShape(grid, anchor) ||
    grid.baseY !== anchor.baseY ||
    grid.cursorX !== anchor.cursorX ||
    grid.cursorY !== anchor.cursorY
  ) {
    return false
  }
  const line = grid.getLine(grid.baseY + grid.cursorY)
  if (!line) {
    return false
  }
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  for (let col = 0; col < anchor.prefix.length; col += 1) {
    const ch = line.readCell(col, scratch) ? resolveCellCharForRow(scratch, col, grid.cursorX) : ' '
    if (ch !== anchor.prefix[col]) {
      return false
    }
  }
  return matchesContextRows(grid, anchor.contextRows)
}

export type ActiveRowState = {
  readonly baseline: RowBaseline
  readonly baseY: number
  readonly sim: RowSimState
  readonly contextRows: readonly string[]
}

/** Verify the authoritative row, next-column boundary, and confirmed field context still match `active`. */
export function matchesPendingBaseline(
  grid: TerminalGridSnapshot,
  active: ActiveRowState,
  confirmedContextRows: readonly string[] | null
): boolean {
  if (
    !hasValidGridCoords(grid) ||
    !sameGridShape(grid, active.baseline) ||
    grid.baseY !== active.baseY ||
    grid.cursorX !== active.baseline.cursorX ||
    grid.cursorY !== active.baseline.viewportRow
  ) {
    return false
  }
  const liveLine = grid.getLine(grid.baseY + grid.cursorY)
  if (!liveLine || !matchesUnchangedRow(grid, active, liveLine, confirmedContextRows)) {
    return false
  }
  // Check the cell immediately beyond the active span so newly drawn borders cannot be overwritten.
  const spanEnd = Math.max(active.sim.dirtyMax, active.sim.visitedMax)
  const boundaryEnd = Math.min(grid.cols - 1, Math.max(spanEnd + 1, active.sim.cursorCol + 1))
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  for (let col = spanEnd + 1; col <= boundaryEnd; col += 1) {
    const ch = liveLine.readCell(col, scratch)
      ? resolveCellCharForRow(scratch, col, grid.cursorX)
      : ' '
    if (ch !== active.baseline.chars[col]) {
      return false
    }
  }
  return true
}

export function matchesUnchangedRow(
  grid: TerminalGridSnapshot,
  active: ActiveRowState,
  liveLine: TerminalGridLine,
  confirmedContextRows: readonly string[] | null
): boolean {
  if (!isLiveRowUnchangedFromBaseline(active.baseline, active.sim, liveLine, grid.cursorX)) {
    return false
  }
  return confirmedContextRows === null || matchesContextRows(grid, confirmedContextRows)
}

export function resolveReconcileTarget(
  grid: TerminalGridSnapshot,
  active: ActiveRowState
): { liveLine: TerminalGridLine; sameAbsoluteRow: boolean } | null {
  if (!hasValidGridCoords(grid) || !sameGridShape(grid, active.baseline)) {
    return null
  }
  const rowShift = Math.abs(grid.cursorY - active.baseline.viewportRow)
  const absRowShift = Math.abs(
    grid.baseY + grid.cursorY - (active.baseY + active.baseline.viewportRow)
  )
  if (rowShift > MAX_VERTICAL_SHIFT || absRowShift > MAX_VERTICAL_SHIFT) {
    return null
  }
  const liveLine = grid.getLine(grid.baseY + grid.cursorY)
  if (!liveLine) {
    return null
  }
  return { liveLine, sameAbsoluteRow: grid.baseY === active.baseY && rowShift === 0 }
}

export function captureActiveRow(grid: TerminalGridSnapshot): ActiveRowState | null {
  const baseline = captureRowBaseline(grid)
  const contextRows = baseline ? captureContextRows(grid) : null
  if (!baseline || !contextRows) {
    return null
  }
  return { baseline, baseY: grid.baseY, sim: createRowSimState(baseline), contextRows }
}
