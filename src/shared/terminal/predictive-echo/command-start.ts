import type { TerminalGridSnapshot } from './contracts'
import { hasValidGridCoords, type ActiveRowState } from './grid-anchor'
import { captureRowBaseline, type PredictionOp, type RowBaseline } from './row-ops'

const isLineEnd = (data: string): boolean => data === '\r' || data === '\n' || data === '\x03'

/** Where an Enter or Ctrl+C ended a command line: the cursor's row, and the text left of it. */
export type LineEnd = { readonly row: number; readonly text: readonly string[] }

const lineEndAt = (grid: TerminalGridSnapshot, line: RowBaseline | null): LineEnd => ({
  row: grid.baseY + grid.cursorY,
  text: line ? line.chars.slice(0, line.cursorX) : []
})

/** Whether `line` no longer shows `text` from its first column. */
const replaces = (line: RowBaseline, text: readonly string[]): boolean =>
  text.some((char, col) => line.chars[col] !== char)

/** Where input the engine did not see ended the command line, if it did. */
export const unseenLineEnd = (data: string, grid: TerminalGridSnapshot): LineEnd | null =>
  isLineEnd(data.slice(-1)) ? lineEndAt(grid, captureRowBaseline(grid)) : null

/**
 * Where the shell's command line starts, learned at the first key of a command line: the cursor
 * column then, and the text left of it (the prompt). Tab completion, history recall and redraws
 * keep it. Backspace and Left stop there on any row that shows the same text left of that column;
 * on other rows the start is unknown and they are predicted as before.
 */
export class CommandStart {
  private start: { readonly col: number; readonly prompt: readonly string[] } | null = null
  /**
   * Set until the first key of a command line: 'pane' before the pane's first key, else where the
   * Enter or Ctrl+C, seen or not, ended the last command line.
   */
  private lineEnd: LineEnd | 'pane' | null = 'pane'
  /** While earlier predictions wait for their echo after a key was refused at the start. */
  private stall: { lineChanged: boolean } | null = null

  noteKey(data: string, grid: TerminalGridSnapshot): void {
    const end = this.lineEnd
    const endsLine = isLineEnd(data)
    const valid = (end !== null || endsLine) && hasValidGridCoords(grid)
    const line = valid ? captureRowBaseline(grid) : null
    // Why: until Enter's echo takes the cursor to the next line, the next prompt is not drawn
    // yet, and a key typed now lands after it with the typed-ahead text, so keep the last start.
    // Late echoes of keys typed before the Enter only add text right of where it was typed; a
    // new line replaces the text left of it. The row alone is not enough: once the scrollback is
    // full, xterm keeps baseY + cursorY fixed as the screen scrolls.
    const pastLineEnd =
      end === 'pane' ||
      (end !== null &&
        (end.row !== grid.baseY + grid.cursorY || (line !== null && replaces(line, end.text))))
    if (pastLineEnd && line && line.cursorX > 0) {
      this.start = { col: line.cursorX, prompt: line.chars.slice(0, line.cursorX) }
    }
    this.lineEnd = endsLine ? lineEndAt(grid, line) : null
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
   * at `lineEnd`.
   */
  noteUnseenInput(lineEnd: LineEnd | null): void {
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
