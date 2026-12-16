import type { TerminalGridSnapshot } from './contracts'
import type { ActiveRowState } from './grid-anchor'

const absoluteRow = (active: ActiveRowState): number => active.baseY + active.baseline.viewportRow

/** Where the current prediction epoch's input began: the cursor's row and column at its first key. */
export class InputStart {
  private start: { row: number; col: number } | null = null

  /** The column Backspace and Left stop at on `active`'s row. The epoch's first key records it. */
  stopColumn(active: ActiveRowState): number {
    const row = absoluteRow(active)
    this.start ??= { row, col: active.baseline.cursorX }
    return this.start.row === row ? this.start.col : 0
  }

  /**
   * Reconcile accepted `active`'s line redrawn on the cursor row of `grid`, up to MAX_VERTICAL_SHIFT
   * rows away. It matched from column 0, so the input starts at the same column on that row.
   */
  follow(active: ActiveRowState, grid: TerminalGridSnapshot): void {
    if (this.start?.row === absoluteRow(active)) {
      this.start.row = grid.baseY + grid.cursorY
    }
  }

  clear(): void {
    this.start = null
  }
}
