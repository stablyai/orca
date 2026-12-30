import type { TerminalLine, TerminalLineCell } from './terminal-line-applied-columns'

type StyledCell = TerminalLineCell & {
  isBgDefault(): boolean | number
  isInverse(): boolean | number
  isUnderline(): boolean | number
  isOverline(): boolean | number
  isStrikethrough(): boolean | number
}

type HistoryGrid<Cell extends StyledCell> = {
  cols: number
  rows: number
  buffer: {
    normal: {
      baseY: number
      getNullCell(): Cell
      getLine(row: number): TerminalLine<Cell> | undefined
    }
  }
}

function viewportRows(rows: number): number {
  return Math.max(1, Math.floor(Number.isFinite(rows) ? rows : 24))
}

// Reset stale TUI margins and origin mode before moving the cursor.
function groundAtRow(row: number): string {
  return `\x1b[?6l\x1b[r\x1b[${row};1H`
}

/** Keep restored history in scrollback while a fresh shell starts on a blank viewport. */
export function buildFreshShellViewportBlankingSequence(rows: number): string {
  // Newlines preserve scrollback unlike CSI S.
  return `${groundAtRow(viewportRows(rows))}${'\r\n'.repeat(viewportRows(rows))}\x1b[H`
}

/**
 * Where a fresh shell starts after restored history. ConPTY repaints its whole viewport by
 * coordinates over the restored rows, so a Windows-owned shell starts on a blank viewport. Any
 * other shell starts on a new last row, keeping the history in view; the dead process's cursor
 * can sit mid-screen (an agent's input box), so the start never depends on it.
 */
export function buildFreshShellViewportSequence(rows: number, ownerIsConpty: boolean): string {
  return ownerIsConpty
    ? buildFreshShellViewportBlankingSequence(rows)
    : `${groundAtRow(viewportRows(rows))}\r\n`
}

function rowHasVisibleStyling<Cell extends StyledCell>(
  line: TerminalLine<Cell>,
  cols: number,
  cell: Cell
): boolean {
  for (let col = 0; col < cols; col++) {
    const attr = line.getCell(col, cell)
    if (
      attr &&
      (!attr.isBgDefault() ||
        attr.isInverse() ||
        attr.isUnderline() ||
        attr.isOverline() ||
        attr.isStrikethrough())
    ) {
      return true
    }
  }
  return false
}

/** Place a new POSIX shell below the last recovered row, including styled blank cells. */
export function buildFreshShellAfterHistorySequence<Cell extends StyledCell>(
  terminal: HistoryGrid<Cell>
): string {
  const {
    cols,
    rows,
    buffer: { normal }
  } = terminal
  const cell = normal.getNullCell()
  for (let row = rows; row >= 1; row--) {
    const line = normal.getLine(normal.baseY + row - 1)
    if (line && (line.translateToString(true).trim() || rowHasVisibleStyling(line, cols, cell))) {
      // A hard line feed clears a reused row's wrap flag and scrolls only when the viewport is full.
      return `${groundAtRow(row)}\r\n`
    }
  }
  return groundAtRow(1)
}
