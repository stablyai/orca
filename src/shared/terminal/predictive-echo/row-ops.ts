import type { MutableGridCell, TerminalBufferKind, TerminalGridSnapshot } from './contracts'
import { MAX_MIDLINE_SHIFT_COLS, isBoxDrawingOrBorderChar } from './policy'

type PredictionOpKind = 'insert' | 'backspace' | 'cursor-left' | 'cursor-right'

export type PredictionOp = {
  readonly epoch: number
  readonly inputSeq: number | null
  readonly createdAt: number
  readonly kind: PredictionOpKind
  readonly char: string
  ackedAt: number | null
}

type AnchorMeta = {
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

function normalizeCellChar(raw: string): string {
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

/** Trims `segLastText` first. Null when the trim ran out of steps, so the text's end is unknown. */
function hasTextFrom(state: RowSimState, col: number): boolean | null {
  if (state.segLastText >= col && !trimTrailingBlanksTo(state, col)) {
    return null
  }
  return state.segLastText >= col
}

function noteCellsChanged(state: RowSimState, first: number, last: number): void {
  if (first < state.dirtyMin) {
    state.dirtyMin = first
  }
  if (last > state.dirtyMax) {
    state.dirtyMax = last
  }
}

function applyInsert(state: RowSimState, char: string, cols: number): boolean {
  const { widths, edits, segStart, segLimit } = state
  const col = state.cursorCol
  if (col < segStart || col >= cols - 1 || widths[col] !== 1 || segLimit <= col + 1) {
    return false
  }
  const pushesText = hasTextFrom(state, col)
  if (pushesText === null) {
    return false
  }
  let lastChanged = col
  if (pushesText) {
    const maxShiftedCol = segLimit === cols ? cols - 2 : segLimit - 1
    if (
      state.segRightmostWide >= col ||
      state.segLastText >= maxShiftedCol ||
      state.segLastText - col > MAX_MIDLINE_SHIFT_COLS
    ) {
      return false
    }
    lastChanged = state.segLastText + 1
    for (let c = lastChanged; c > col; c -= 1) {
      edits.set(c, readSimChar(state, c - 1))
    }
    state.segLastText = lastChanged
  } else if (char !== ' ') {
    state.segLastText = col
  }
  edits.set(col, char)
  noteCellsChanged(state, col, lastChanged)
  state.cursorCol = col + 1
  return true
}

function applyBackspace(state: RowSimState): boolean {
  const { widths, edits, segStart, segLimit } = state
  const col = state.cursorCol
  const target = col - 1
  if (target < segStart || col >= segLimit || widths[target] !== 1) {
    return false
  }
  const pullsText = hasTextFrom(state, col)
  if (pullsText === null) {
    return false
  }
  let lastChanged = target
  if (pullsText) {
    if (state.segRightmostWide >= col || state.segLastText - col > MAX_MIDLINE_SHIFT_COLS) {
      return false
    }
    lastChanged = state.segLastText
    for (let c = target; c < lastChanged; c += 1) {
      edits.set(c, readSimChar(state, c + 1))
    }
  }
  edits.set(lastChanged, ' ')
  if (state.segLastText === lastChanged) {
    state.segLastText = lastChanged - 1
  }
  noteCellsChanged(state, target, lastChanged)
  state.cursorCol = target
  return true
}

function applyCursorLeft(state: RowSimState, cols: number): boolean {
  const { widths, segStart, segLimit } = state
  const col = state.cursorCol
  if (
    col <= segStart ||
    col >= segLimit ||
    widths[col - 1] !== 1 ||
    (col < cols && widths[col] !== 1)
  ) {
    return false
  }
  state.cursorCol = col - 1
  return true
}

function applyCursorRight(state: RowSimState, cols: number): boolean {
  const { widths, segLimit } = state
  const col = state.cursorCol
  if (col >= cols - 1 || col + 1 >= segLimit || widths[col] !== 1 || widths[col + 1] !== 1) {
    return false
  }
  state.cursorCol = col + 1
  return true
}

function applyOpOfKind(state: RowSimState, op: PredictionOp, cols: number): boolean {
  switch (op.kind) {
    case 'insert':
      return applyInsert(state, op.char, cols)
    case 'backspace':
      return applyBackspace(state)
    case 'cursor-left':
      return applyCursorLeft(state, cols)
    case 'cursor-right':
      return applyCursorRight(state, cols)
  }
}

/** False when the row cannot take the op, which ends the prediction. */
export function applyRowOp(state: RowSimState, op: PredictionOp, cols: number): boolean {
  if (!applyOpOfKind(state, op, cols)) {
    return false
  }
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
