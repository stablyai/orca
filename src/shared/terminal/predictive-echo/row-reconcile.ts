import type {
  MutableGridCell,
  PredictedCell,
  PredictiveEchoOverlayState,
  PredictiveEchoStyle,
  TerminalGridLine
} from './contracts'
import {
  applyRowOp,
  createRowSimState,
  readSimChar,
  resolveCellCharForRow,
  type PredictionOp,
  type RowBaseline,
  type RowSimState
} from './row-ops'

function matchesLiveRangeFromSim(
  line: TerminalGridLine,
  state: RowSimState,
  liveCursorX: number,
  minCol: number,
  maxCol: number,
  scratch: MutableGridCell
): boolean {
  for (let col = minCol; col <= maxCol; col += 1) {
    const actual = line.readCell(col, scratch)
      ? resolveCellCharForRow(scratch, col, liveCursorX)
      : ' '
    if (actual !== readSimChar(state, col)) {
      return false
    }
  }
  return true
}

function matchesLiveRangeFromBaseline(
  line: TerminalGridLine,
  baselineChars: readonly string[],
  liveCursorX: number,
  minCol: number,
  maxCol: number,
  scratch: MutableGridCell
): boolean {
  for (let col = minCol; col <= maxCol; col += 1) {
    const actual = line.readCell(col, scratch)
      ? resolveCellCharForRow(scratch, col, liveCursorX)
      : ' '
    if (actual !== baselineChars[col]) {
      return false
    }
  }
  return true
}

/** O(|ops|) allocation-free check whether any prefix of `ops` can place the cursor at `targetCol`. */
function canOpsReachCursor(
  startCol: number,
  segStart: number,
  segLimit: number,
  cols: number,
  ops: readonly PredictionOp[],
  targetCol: number
): boolean {
  let col = startCol
  const maxCol = Math.min(cols, segLimit) - 1
  for (const op of ops) {
    col += op.kind === 'insert' || op.kind === 'cursor-right' ? 1 : -1
    if (col < segStart || col > maxCol) {
      return false
    }
    if (col === targetCol) {
      return true
    }
  }
  return false
}

function isSimNetZeroFromBaseline(baseline: RowBaseline, state: RowSimState): boolean {
  if (state.cursorCol !== baseline.cursorX) {
    return false
  }
  for (const [col, ch] of state.edits) {
    if (ch !== baseline.chars[col]) {
      return false
    }
  }
  return true
}

/**
 * Return the earliest non-trivial prefix length (1..ops.length) whose simulated row and cursor
 * match `liveLine`, or 0 when none matches. Skips net-zero prefixes (indistinguishable from no
 * echo) and validates the full row prefix `0..maxCol` so prompt rewrites cannot false-confirm.
 */
export function findFirstMatchingOpPrefix(
  baseline: RowBaseline,
  ops: readonly PredictionOp[],
  liveLine: TerminalGridLine,
  liveCursorX: number
): number {
  if (
    ops.length === 0 ||
    !canOpsReachCursor(
      baseline.cursorX,
      baseline.segStart,
      baseline.segLimit,
      baseline.cols,
      ops,
      liveCursorX
    )
  ) {
    return 0
  }
  const state = createRowSimState(baseline)
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  for (let i = 0; i < ops.length; i += 1) {
    if (!applyRowOp(state, ops[i]!, baseline.cols)) {
      return 0
    }
    if (state.cursorCol !== liveCursorX || isSimNetZeroFromBaseline(baseline, state)) {
      continue
    }
    const minCol = Math.min(state.dirtyMin, state.visitedMin)
    const maxCol = Math.max(state.dirtyMax, state.visitedMax)
    if (
      matchesLiveRangeFromSim(liveLine, state, liveCursorX, minCol, maxCol, scratch) &&
      (minCol === 0 ||
        matchesLiveRangeFromSim(liveLine, state, liveCursorX, 0, minCol - 1, scratch))
    ) {
      return i + 1
    }
  }
  return 0
}

/** True when the live row still matches `baseline` across `0..maxCol` (prompt prefix + edit span). */
export function isLiveRowUnchangedFromBaseline(
  baseline: RowBaseline,
  sim: Pick<RowSimState, 'dirtyMin' | 'dirtyMax' | 'visitedMin' | 'visitedMax'>,
  liveLine: TerminalGridLine,
  liveCursorX: number
): boolean {
  if (liveCursorX !== baseline.cursorX) {
    return false
  }
  const maxCol = Math.max(sim.dirtyMax, sim.visitedMax)
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  return matchesLiveRangeFromBaseline(liveLine, baseline.chars, liveCursorX, 0, maxCol, scratch)
}

export function buildPredictedCells(
  baseline: RowBaseline,
  sim: RowSimState,
  viewportRow: number
): PredictedCell[] {
  if (sim.dirtyMax < sim.dirtyMin || sim.edits.size === 0) {
    return []
  }
  const cells: PredictedCell[] = []
  for (let col = sim.dirtyMin; col <= sim.dirtyMax; col += 1) {
    const nextChar = sim.edits.get(col)
    if (nextChar === undefined || nextChar === baseline.chars[col]) {
      continue
    }
    cells.push({
      row: viewportRow,
      col,
      char: nextChar,
      kind: nextChar === ' ' ? 'erase' : 'char'
    })
  }
  return cells
}

export function samePredictedCells(
  left: readonly PredictedCell[],
  right: readonly PredictedCell[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!
    const b = right[i]!
    if (a.row !== b.row || a.col !== b.col || a.char !== b.char || a.kind !== b.kind) {
      return false
    }
  }
  return true
}

export function transitionHiddenOverlay(
  current: PredictiveEchoOverlayState,
  style: PredictiveEchoStyle
): PredictiveEchoOverlayState {
  if (!current.visible && current.cells.length === 0) {
    return current
  }
  return {
    visible: false,
    style,
    cells: [],
    cursorRow: 0,
    cursorCol: 0,
    revision: current.revision + 1
  }
}

export function transitionVisibleOverlay(
  current: PredictiveEchoOverlayState,
  style: PredictiveEchoStyle,
  baseline: RowBaseline,
  sim: RowSimState
): PredictiveEchoOverlayState {
  const cells = buildPredictedCells(baseline, sim, baseline.viewportRow)
  const cursorRow = baseline.viewportRow
  const cursorCol = sim.cursorCol
  if (cells.length === 0 && cursorCol === baseline.cursorX) {
    return transitionHiddenOverlay(current, style)
  }
  if (
    current.visible &&
    current.style === style &&
    current.cursorRow === cursorRow &&
    current.cursorCol === cursorCol &&
    samePredictedCells(current.cells, cells)
  ) {
    return current
  }
  return {
    visible: true,
    style,
    cells,
    cursorRow,
    cursorCol,
    revision: current.revision + 1
  }
}
