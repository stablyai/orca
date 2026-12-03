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

/** Place a new POSIX shell below the recovered content, including content below the saved cursor. */
export function buildFreshShellAfterHistorySequence(terminal: {
  rows: number
  buffer: {
    normal: {
      baseY: number
      getLine(row: number): { translateToString(trimRight: boolean): string } | undefined
    }
  }
}): string {
  const {
    rows,
    buffer: { normal }
  } = terminal
  for (let row = rows; row >= 1; row--) {
    const line = normal.getLine(normal.baseY + row - 1)
    if (line?.translateToString(true).trimEnd()) {
      // A full viewport needs one real line feed so the first recovered row enters scrollback.
      return row === rows ? groundAtRow(row) + '\r\n' : groundAtRow(row + 1)
    }
  }
  return groundAtRow(1)
}
