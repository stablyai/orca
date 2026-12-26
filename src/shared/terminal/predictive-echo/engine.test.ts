import { describe, expect, it } from 'vitest'
import type {
  MutableGridCell,
  TerminalBufferKind,
  TerminalGridLine,
  TerminalGridSnapshot
} from './contracts'
import { PredictiveEchoEngine } from './engine'

type FakeCell = { char: string; width: number; dim: boolean }

class FakeGrid implements TerminalGridSnapshot {
  bufferType: TerminalBufferKind = 'normal'
  baseY = 0
  viewportY = 0
  cursorX = 0
  cursorY = 0
  showCursor = true
  private lines: FakeCell[][]

  constructor(
    public cols = 40,
    public rows = 10
  ) {
    this.lines = Array.from({ length: rows }, () => this.blankRow())
  }

  private blankRow = (): FakeCell[] =>
    Array.from({ length: this.cols }, () => ({ char: ' ', width: 1, dim: false }))

  private ensure(absRow: number): FakeCell[] {
    while (this.lines.length <= absRow) {
      this.lines.push(this.blankRow())
    }
    return this.lines[absRow]!
  }

  setRow(row: number, text: string, startCol = 0, dim = false): void {
    const line = this.ensure(row)
    for (let i = 0; i < text.length && startCol + i < this.cols; i += 1) {
      line[startCol + i] = { char: text[i]!, width: 1, dim }
    }
  }

  echo(text: string): void {
    const line = this.ensure(this.baseY + this.cursorY)
    for (const ch of text) {
      if (this.cursorX < this.cols) {
        line[this.cursorX] = { char: ch, width: 1, dim: false }
        this.cursorX += 1
      }
    }
  }

  clear(row: number, startCol = 0, endCol = this.cols): void {
    const line = this.ensure(row)
    for (let c = startCol; c < Math.min(endCol, this.cols); c += 1) {
      line[c] = { char: ' ', width: 1, dim: false }
    }
  }

  resetRow(row: number, text: string, cursorX?: number): void {
    this.clear(row)
    this.setRow(row, text)
    if (cursorX !== undefined) {
      this.cursorX = cursorX
    }
  }

  getLine(absRow: number): TerminalGridLine | null {
    const row = this.lines[absRow]
    if (!row) {
      return null
    }
    return {
      isWrapped: false,
      length: row.length,
      readCell(col: number, out: MutableGridCell): boolean {
        const cell = row[col]
        if (!cell) {
          return false
        }
        out.char = cell.char
        out.width = cell.width
        out.dim = cell.dim
        return true
      }
    }
  }
}

function confirmChar(
  engine: PredictiveEchoEngine,
  grid: FakeGrid,
  ch: string,
  now: number,
  inputSeq?: number
): void {
  engine.onUserInput({ data: ch, now, inputSeq }, grid)
  grid.echo(ch)
  engine.reconcile(grid, now + 80)
}

describe('PredictiveEchoEngine', () => {
  it('never leaks passwords across silent, net-zero, masked-star, or rewritten prompts', () => {
    const grid = new FakeGrid()
    grid.cursorY = 2
    grid.resetRow(2, 'Password: ', 10)
    const engine = new PredictiveEchoEngine({ mode: 'always' })
    engine.onUserInput({ data: 's', now: 0 }, grid)
    engine.onUserInput({ data: '\x7f', now: 40 }, grid)
    grid.setRow(0, 'spinner')
    engine.reconcile(grid, 160)
    expect(engine.onUserInput({ data: 'e', now: 170 }, grid).visible).toBe(false)
    const maskGrid = new FakeGrid()
    maskGrid.resetRow(0, 'Password:  (Enter)', 10)
    const maskEngine = new PredictiveEchoEngine({ mode: 'always' })
    maskEngine.onUserInput({ data: 's', now: 0 }, maskGrid)
    maskEngine.onUserInput({ data: '\x7f', now: 20 }, maskGrid)
    maskEngine.onUserInput({ data: '*', now: 40 }, maskGrid)
    maskGrid.resetRow(0, 'Password: * (Enter)', 11)
    maskEngine.reconcile(maskGrid, 100)
    expect(maskEngine.onUserInput({ data: 'e', now: 120 }, maskGrid).visible).toBe(false)
    const rwGrid = new FakeGrid()
    rwGrid.resetRow(0, '$ ', 2)
    const rwEngine = new PredictiveEchoEngine({ mode: 'always' })
    confirmChar(rwEngine, rwGrid, 'a', 0)
    rwGrid.resetRow(0, 'PW ', 3)
    expect(rwEngine.onUserInput({ data: 's', now: 110 }, rwGrid).visible).toBe(false)
    rwGrid.resetRow(0, '$ ', 2)
    rwEngine.reset()
    confirmChar(rwEngine, rwGrid, 'a', 200)
    expect(rwEngine.onUserInput({ data: 'b', now: 290 }, rwGrid).visible).toBe(true)
    rwGrid.resetRow(0, 'PW ', 3)
    expect(rwEngine.onUserInput({ data: 's', now: 300 }, rwGrid).visible).toBe(false)
    const formGrid = new FakeGrid()
    formGrid.setRow(1, 'Username')
    formGrid.cursorY = 2
    formGrid.resetRow(2, '> ', 2)
    const formEngine = new PredictiveEchoEngine({ mode: 'always' })
    formEngine.onUserInput({ data: 'a', now: 0 }, formGrid)
    formEngine.onUserInput({ data: 's', now: 10 }, formGrid)
    formGrid.echo('a')
    formGrid.resetRow(1, 'Password')
    expect(formEngine.reconcile(formGrid, 80).visible).toBe(false)
    formGrid.resetRow(1, 'Username')
    formGrid.resetRow(2, '> ', 2)
    formEngine.reset()
    confirmChar(formEngine, formGrid, 'a', 100)
    formEngine.onUserInput({ data: '\x7f', now: 200 }, formGrid)
    formGrid.resetRow(1, 'Password')
    expect(formEngine.reconcile(formGrid, 230).visible).toBe(false)
    expect(formEngine.onUserInput({ data: 's', now: 240 }, formGrid).visible).toBe(false)
    const scrollGrid = new FakeGrid()
    scrollGrid.resetRow(0, '$ ', 2)
    const scrollEngine = new PredictiveEchoEngine({ mode: 'always' })
    confirmChar(scrollEngine, scrollGrid, 'a', 0)
    scrollGrid.baseY = 1
    scrollGrid.viewportY = 1
    scrollGrid.setRow(1, '$ a')
    expect(scrollEngine.onUserInput({ data: 's', now: 120 }, scrollGrid).visible).toBe(false)
    scrollGrid.echo('s')
    scrollEngine.reconcile(scrollGrid, 200)
    expect(scrollEngine.onUserInput({ data: 'b', now: 210 }, scrollGrid).visible).toBe(true)
    scrollGrid.baseY = 2
    scrollGrid.viewportY = 2
    scrollGrid.setRow(2, '$ as')
    expect(scrollEngine.onUserInput({ data: 'c', now: 220 }, scrollGrid).visible).toBe(false)
  })
})
