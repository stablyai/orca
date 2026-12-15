import type { MutableGridCell, TerminalBufferKind, TerminalGridSnapshot } from './contracts'
import { MAX_MIDLINE_SHIFT_COLS, isBoxDrawingOrBorderChar } from './policy'

export type PredictionOpKind = 'insert' | 'backspace' | 'cursor-left' | 'cursor-right'

export type PredictionOp = {
  readonly epoch: number
  readonly inputSeq: number | null
  readonly createdAt: number
  readonly kind: PredictionOpKind
  readonly char: string
  ackedAt: number | null
}

export type AnchorMeta = {
  readonly bufferType: TerminalBufferKind
  readonly cols: number
  readonly rows: number
}

export type ConfirmedAnchor = AnchorMeta & { readonly cursorX: number; readonly cursorY: number }

/**
 * Immutable single-row snapshot scoped to the cursor's border-bounded segment `[segStart, segLimit)`.
 * Ops never cross borders or create wide glyphs, so segment bounds stay scalar and immutable.
 */
export type RowBaseline = AnchorMeta & {
  readonly viewportRow: number
  readonly cursorX: number
  readonly chars: readonly string[]
  readonly widths: Uint8Array
  readonly segStart: number
  readonly segLimit: number
  readonly segLastText: number
  readonly segRightmostWide: number
}

export type RowSimState = {
  readonly baselineChars: readonly string[]
  readonly widths: Uint8Array
  readonly edits: Map<number, string>
  readonly segStart: number
  readonly segLimit: number
  readonly segRightmostWide: number
  segLastText: number
  cursorCol: number
  dirtyMin: number
  dirtyMax: number
  visitedMin: number
  visitedMax: number
}

export function sameGridShape(grid: TerminalGridSnapshot, anchor: AnchorMeta): boolean {
  return (
    grid.bufferType === anchor.bufferType && grid.cols === anchor.cols && grid.rows === anchor.rows
  )
}

export function normalizeCellChar(raw: string): string {
  return raw.length === 0 ? ' ' : raw
}

/** Allocation-free live/baseline cell char normalization: dim non-border cells at/after cursor count as blank. */
export function resolveCellCharForRow(cell: MutableGridCell, col: number, cursorX: number): string {
  const ch = normalizeCellChar(cell.char)
  if (col >= cursorX && cell.dim && !isBoxDrawingOrBorderChar(ch)) {
    return ' '
  }
  return ch
}

function resolveCellWidthForRow(cell: MutableGridCell, col: number, cursorX: number): number {
  const ch = normalizeCellChar(cell.char)
  if (col >= cursorX && cell.dim && !isBoxDrawingOrBorderChar(ch)) {
    return 1
  }
  return cell.width
}

export function readSimChar(state: RowSimState, col: number): string {
  return state.edits.get(col) ?? state.baselineChars[col]!
}

/** Snapshot one row and compute scalar bounds for the cursor's border-bounded segment in O(cols). */
export function captureRowBaseline(grid: TerminalGridSnapshot): RowBaseline | null {
  if (
    grid.cols <= 1 ||
    grid.rows <= 0 ||
    grid.cursorX < 0 ||
    grid.cursorX >= grid.cols ||
    grid.cursorY < 0 ||
    grid.cursorY >= grid.rows
  ) {
    return null
  }
  const line = grid.getLine(grid.baseY + grid.cursorY)
  if (!line) {
    return null
  }
  const cols = grid.cols
  const chars: string[] = []
  const widths = new Uint8Array(cols)
  const scratch: MutableGridCell = { char: ' ', width: 1, dim: false }
  for (let col = 0; col < cols; col += 1) {
    if (line.readCell(col, scratch)) {
      chars.push(resolveCellCharForRow(scratch, col, grid.cursorX))
      widths[col] = resolveCellWidthForRow(scratch, col, grid.cursorX)
    } else {
      chars.push(' ')
      widths[col] = 1
    }
  }

  let segStart = 0
  for (let col = grid.cursorX - 1; col >= 0; col -= 1) {
    if (isBoxDrawingOrBorderChar(chars[col]!)) {
      segStart = col + 1
      break
    }
  }
  let segLimit = cols
  for (let col = grid.cursorX; col < cols; col += 1) {
    if (isBoxDrawingOrBorderChar(chars[col]!)) {
      segLimit = col
      break
    }
  }
  let segLastText = segStart - 1
  let segRightmostWide = -1
  for (let col = segStart; col < segLimit; col += 1) {
    if (chars[col] !== ' ') {
      segLastText = col
    }
    if (widths[col] !== 1) {
      segRightmostWide = col
    }
  }

  return {
    bufferType: grid.bufferType,
    cols,
    rows: grid.rows,
    viewportRow: grid.cursorY,
    cursorX: grid.cursorX,
    chars,
    widths,
    segStart,
    segLimit,
    segLastText,
    segRightmostWide
  }
}

export function createRowSimState(baseline: RowBaseline): RowSimState {
  const clampedCursor = Math.min(baseline.cursorX, baseline.cols - 1)
  return {
    baselineChars: baseline.chars,
    widths: baseline.widths,
    edits: new Map(),
    segStart: baseline.segStart,
    segLimit: baseline.segLimit,
    segRightmostWide: baseline.segRightmostWide,
    segLastText: baseline.segLastText,
    cursorCol: baseline.cursorX,
    dirtyMin: baseline.cols,
    dirtyMax: -1,
    visitedMin: clampedCursor,
    visitedMax: clampedCursor
  }
}

function noteCursorVisited(state: RowSimState, col: number, cols: number): void {
  const clamped = Math.max(0, Math.min(cols - 1, col))
  if (clamped < state.visitedMin) {
    state.visitedMin = clamped
  }
  if (clamped > state.visitedMax) {
    state.visitedMax = clamped
  }
}

/** Trim trailing blank upper-bound cells at most `MAX_MIDLINE_SHIFT_COLS` steps so shift checks stay O(1)-bounded. */
function trimTrailingBlanksTo(state: RowSimState, minCol: number): boolean {
  let steps = 0
  while (state.segLastText >= minCol && readSimChar(state, state.segLastText) === ' ') {
    state.segLastText -= 1
    steps += 1
    if (steps > MAX_MIDLINE_SHIFT_COLS) {
      return false
    }
  }
  return true
}

/**
 * Applies `op` to the simulated row, or returns false when it cannot be predicted. Backspace and Left
 * stop at `inputStartCol`, where this epoch's input began: the text left of it may be the prompt.
 */
export function applyRowOp(
  state: RowSimState,
  op: PredictionOp,
  cols: number,
  inputStartCol = 0
): boolean {
  const { widths, edits, segStart, segLimit, segRightmostWide } = state
  const col = state.cursorCol
  const leftStop = Math.max(segStart, inputStartCol)

  if (op.kind === 'insert') {
    if (col < segStart || col >= cols - 1 || widths[col] !== 1 || segLimit <= col + 1) {
      return false
    }
    if (state.segLastText >= col) {
      if (!trimTrailingBlanksTo(state, col)) {
        return false
      }
    }
    if (state.segLastText >= col) {
      const maxShiftedCol = segLimit === cols ? cols - 2 : segLimit - 1
      if (
        segRightmostWide >= col ||
        state.segLastText >= maxShiftedCol ||
        state.segLastText - col > MAX_MIDLINE_SHIFT_COLS
      ) {
        return false
      }
      const newLast = state.segLastText + 1
      for (let c = newLast; c > col; c -= 1) {
        edits.set(c, readSimChar(state, c - 1))
      }
      state.segLastText = newLast
      if (newLast > state.dirtyMax) {
        state.dirtyMax = newLast
      }
    } else if (op.char !== ' ') {
      state.segLastText = col
    }
    edits.set(col, op.char)
    state.cursorCol = col + 1
    if (col < state.dirtyMin) {
      state.dirtyMin = col
    }
    if (col > state.dirtyMax) {
      state.dirtyMax = col
    }
    noteCursorVisited(state, state.cursorCol, cols)
    return true
  }

  if (op.kind === 'backspace') {
    const target = col - 1
    if (target < leftStop || col >= segLimit || widths[target] !== 1) {
      return false
    }
    if (state.segLastText >= col) {
      if (!trimTrailingBlanksTo(state, col)) {
        return false
      }
    }
    if (state.segLastText >= col) {
      if (segRightmostWide >= col || state.segLastText - col > MAX_MIDLINE_SHIFT_COLS) {
        return false
      }
      for (let c = target; c < state.segLastText; c += 1) {
        edits.set(c, readSimChar(state, c + 1))
      }
      edits.set(state.segLastText, ' ')
      if (state.segLastText > state.dirtyMax) {
        state.dirtyMax = state.segLastText
      }
      state.segLastText -= 1
    } else {
      edits.set(target, ' ')
      if (target > state.dirtyMax) {
        state.dirtyMax = target
      }
      if (state.segLastText === target) {
        state.segLastText = target - 1
      }
    }
    state.cursorCol = target
    if (target < state.dirtyMin) {
      state.dirtyMin = target
    }
    noteCursorVisited(state, target, cols)
    return true
  }

  if (op.kind === 'cursor-left') {
    if (
      col <= leftStop ||
      col >= segLimit ||
      widths[col - 1] !== 1 ||
      (col < cols && widths[col] !== 1)
    ) {
      return false
    }
    state.cursorCol = col - 1
    noteCursorVisited(state, state.cursorCol, cols)
    return true
  }

  if (col >= cols - 1 || col + 1 >= segLimit || widths[col] !== 1 || widths[col + 1] !== 1) {
    return false
  }
  state.cursorCol = col + 1
  noteCursorVisited(state, state.cursorCol, cols)
  return true
}

export function simulateRowOps(
  baseline: RowBaseline,
  ops: readonly PredictionOp[]
): RowSimState | null {
  const state = createRowSimState(baseline)
  for (const op of ops) {
    if (!applyRowOp(state, op, baseline.cols)) {
      return null
    }
  }
  return state
}
