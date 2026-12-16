import type { TerminalGridSnapshot } from './contracts'
import { hasValidGridCoords, type ActiveRowState } from './grid-anchor'
import { captureRowBaseline, type PredictionOp, type RowBaseline } from './row-ops'

export type CursorCell = { readonly row: number; readonly col: number }

const isLineEnd = (data: string): boolean => data === '\r' || data === '\n' || data === '\x03'

/** Where input the engine did not see left the cursor, if that input ended the command line. */
export const unseenLineEnd = (
  data: string,
  grid: Pick<TerminalGridSnapshot, 'baseY' | 'cursorX' | 'cursorY'>
): CursorCell | null =>
  isLineEnd(data.slice(-1)) ? { row: grid.baseY + grid.cursorY, col: grid.cursorX } : null

/**
 * Where the shell's command line starts, learned at the first key of a command line: the cursor
 * column then, and the text left of it (the prompt). Tab completion, history recall and redraws
 * keep it. Backspace and Left stop there on any row that shows the same text left of that column;
 * on other rows the start is unknown and they are predicted as before.
 */
export class CommandStart {
  private start: { readonly col: number; readonly prompt: readonly string[] } | null = null
  /**
   * Set until the first key of a command line: 'pane' before the pane's first key, else the cursor
   * at the Enter or Ctrl+C, seen or not, that ended the last command line.
   */
  private lineEnd: CursorCell | 'pane' | null = 'pane'
  /** While earlier predictions wait for their echo after a key was refused at the start. */
  private stall: { lineChanged: boolean } | null = null

  noteKey(data: string, grid: TerminalGridSnapshot): void {
    const end = this.lineEnd
    const row = grid.baseY + grid.cursorY
    // Why: until Enter's echo moves the cursor, the next prompt is not drawn yet, and a key typed
    // now lands after it with the typed-ahead text. Keep the last start then instead of learning.
    const moved = end === 'pane' || (end !== null && (end.row !== row || end.col !== grid.cursorX))
    const line = moved && hasValidGridCoords(grid) ? captureRowBaseline(grid) : null
    if (line && line.cursorX > 0) {
      this.start = { col: line.cursorX, prompt: line.chars.slice(0, line.cursorX) }
    }
    this.lineEnd = isLineEnd(data) ? { row, col: grid.cursorX } : null
  }

  /**
   * True when `op` must not be predicted: Backspace or Left at the command start, which the shell
   * refuses, so it changes nothing; or any key while earlier predictions wait for their echo after
   * such a refusal. The predictions already drawn stay until their echo confirms them.
   */
  holds(
    op: PredictionOp | null,
    active: ActiveRowState,
    pending: readonly PredictionOp[]
  ): boolean {
    const movesLeft = op?.kind === 'backspace' || op?.kind === 'cursor-left'
    const stop = movesLeft ? this.stopColumn(active.baseline) : 0
    const refused = stop > 0 && active.sim.cursorCol <= stop
    if (this.stall) {
      // A held key the shell does not refuse changes the line after the echoes still awaited.
      this.stall.lineChanged ||= !refused
      return true
    }
    if (refused && pending.length > 0) {
      this.stall = { lineChanged: false }
    }
    return refused
  }

  /** Ends a stall once its predictions drained; true when a held key may still change the line. */
  release(): boolean {
    const lineChanged = this.stall?.lineChanged === true
    this.stall = null
    return lineChanged
  }

  /**
   * Input that bypassed key input (a paste, file drop or quick command, or a key while prediction
   * was off) may have typed on this line. If it ended in Enter or Ctrl+C, it ended the line instead,
   * with the cursor at `lineEnd`.
   */
  noteUnseenInput(lineEnd: CursorCell | null): void {
    this.lineEnd = lineEnd
  }

  private stopColumn(line: RowBaseline): number {
    const start = this.start
    if (!start || line.cursorX < start.col) {
      return 0
    }
    for (let col = 0; col < start.col; col += 1) {
      if (line.chars[col] !== start.prompt[col]) {
        return 0
      }
    }
    return start.col
  }
}
