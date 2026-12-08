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

  private blankRow(): FakeCell[] {
    return Array.from({ length: this.cols }, () => ({ char: ' ', width: 1, dim: false }))
  }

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
    // 1) Silent prompt + net-zero insert/backspace + unrelated redraw stays tentative.
    const grid = new FakeGrid()
    grid.setRow(2, 'Password: ')
    grid.cursorY = 2
    grid.cursorX = 10
    const engine = new PredictiveEchoEngine({ mode: 'always' })
    engine.onUserInput({ data: 's', now: 0 }, grid)
    engine.onUserInput({ data: '\x7f', now: 40 }, grid)
    grid.setRow(0, 'spinner')
    engine.reconcile(grid, 160)
    expect(engine.onUserInput({ data: 'e', now: 170 }, grid).visible).toBe(false)

    // 2) Masked prompt with hint suffix: s+BS+'*' shifting suffix chars must not promote.
    const maskGrid = new FakeGrid()
    maskGrid.setRow(0, 'Password:  (Enter)')
    maskGrid.cursorX = 10
    const maskEngine = new PredictiveEchoEngine({ mode: 'always' })
    maskEngine.onUserInput({ data: 's', now: 0 }, maskGrid)
    maskEngine.onUserInput({ data: '\x7f', now: 20 }, maskGrid)
    maskEngine.onUserInput({ data: '*', now: 40 }, maskGrid)
    maskGrid.setRow(0, 'Password: * (Enter)')
    maskGrid.cursorX = 11
    maskEngine.reconcile(maskGrid, 100)
    expect(maskEngine.onUserInput({ data: 'e', now: 120 }, maskGrid).visible).toBe(false)

    // 3) In-place prompt rewrite while idle AND while ops are pending invalidates confidence.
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

    // 4) Field-label swap: tentative first-echo relabel AND label-only pending relabel invalidate.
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

    // 5) Bottom-row scroll advancing baseY invalidates both idle and pending state.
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

  it('promotes an in-flight burst, reconciles echoes, and hides when RTT gate closes in auto', () => {
    const grid = new FakeGrid()
    grid.resetRow(0, '$ ', 2)
    const engine = new PredictiveEchoEngine({ mode: 'auto' })
    expect(engine.onUserInput({ data: 'g', now: 0 }, grid).visible).toBe(false)
    expect(engine.onUserInput({ data: 'i', now: 20 }, grid).visible).toBe(false)
    expect(engine.onUserInput({ data: 't', now: 40 }, grid).visible).toBe(false)
    grid.echo('g')
    const afterG = engine.reconcile(grid, 180)
    expect(engine.isAdaptiveActive()).toBe(true)
    expect(afterG.visible).toBe(true)
    expect(afterG.cursorCol).toBe(5)
    expect(afterG.cells).toEqual([
      { row: 0, col: 3, char: 'i', kind: 'char' },
      { row: 0, col: 4, char: 't', kind: 'char' }
    ])
    for (let i = 0; i < 12; i += 1) {
      engine.recordRttSample(5)
    }
    expect(engine.isAdaptiveActive()).toBe(false)
    expect(engine.getOverlayState().visible).toBe(false)
    grid.echo('it')
    expect(engine.reconcile(grid, 220).visible).toBe(false)
    expect(engine.getNextDeadlineAt()).toBeNull()
  })

  it('handles TUI spinners, vertical shifts, and newly drawn live borders cleanly', () => {
    const grid = new FakeGrid(20, 10)
    grid.setRow(3, '│ > ')
    grid.setRow(3, 'Try "fix"', 4, true)
    grid.setRow(3, '│', 14, true)
    grid.cursorY = 3
    grid.cursorX = 4
    const engine = new PredictiveEchoEngine({ mode: 'always' })
    engine.onUserInput({ data: 'h', now: 0 }, grid)
    grid.clear(3, 4, 14)
    grid.echo('h')
    engine.reconcile(grid, 150)
    expect(engine.onUserInput({ data: 'i', now: 200 }, grid).cells).toEqual([
      { row: 3, col: 5, char: 'i', kind: 'char' }
    ])
    grid.setRow(0, '⠋ Thinking...')
    expect(engine.reconcile(grid, 230).visible).toBe(true)
    grid.clear(3)
    grid.setRow(4, '│ > hi')
    grid.setRow(4, '│', 14, true)
    grid.cursorY = 4
    grid.cursorX = 6
    expect(engine.reconcile(grid, 350).visible).toBe(false)
    expect(engine.onUserInput({ data: '!', now: 360 }, grid).visible).toBe(true)
    grid.setRow(4, '│', 8)
    expect(engine.onUserInput({ data: '?', now: 370 }, grid).visible).toBe(false)
  })

  it('keeps overlay hidden over scrollback when mode or style changes and respects exclusions', () => {
    const grid = new FakeGrid()
    grid.resetRow(0, '$ ', 2)
    const engine = new PredictiveEchoEngine({ mode: 'always' })
    confirmChar(engine, grid, 'a', 0)
    expect(engine.onUserInput({ data: 'b', now: 110 }, grid).visible).toBe(true)
    grid.baseY = 20
    grid.viewportY = 10
    expect(engine.expireStale(120, grid).visible).toBe(false)
    expect(engine.setStyle('dim').visible).toBe(false)
    expect(engine.setMode('auto').visible).toBe(false)
    expect(engine.setMode('always').visible).toBe(false)
    grid.viewportY = 20
    grid.resetRow(20, '$ ', 2)
    engine.reset()
    confirmChar(engine, grid, 'a', 200)
    expect(engine.onUserInput({ data: 'b', now: 305 }, grid).visible).toBe(true)
    expect(engine.setForegroundProgram('/usr/bin/vim').visible).toBe(false)
    expect(engine.onUserInput({ data: 'c', now: 310 }, grid).visible).toBe(false)
    engine.setForegroundProgram('claude')
    expect(engine.onUserInput({ data: 'q', now: 400 }, grid).visible).toBe(false)
    grid.echo('q')
    engine.reconcile(grid, 500)
    expect(engine.onUserInput({ data: 'w', now: 510 }, grid).visible).toBe(true)
  })

  it('uses earliest InputAck deadline across pending ops and enforces the pending op cap', () => {
    const grid = new FakeGrid(80, 5)
    grid.resetRow(0, '$ ', 2)
    const engine = new PredictiveEchoEngine({ mode: 'always' })
    engine.onUserInput({ data: 'a', now: 0 }, grid)
    engine.onUserInput({ data: 'b', now: 20, inputSeq: 2 }, grid)
    engine.noteInputAck(2, 50)
    expect(engine.getNextDeadlineAt()).toBe(210)
    expect(engine.expireStale(210).visible).toBe(false)
    expect(engine.hasPendingPredictions()).toBe(false)
    confirmChar(engine, grid, 'a', 300, 1)
    engine.noteInputAck(500, 390)
    engine.onUserInput({ data: 'b', now: 400, inputSeq: 2 }, grid)
    const before = engine.getNextDeadlineAt()!
    expect(before).toBeGreaterThanOrEqual(900)
    engine.noteInputAck(2, 480)
    const after = engine.getNextDeadlineAt()!
    expect(after).toBeLessThan(before)
    expect(engine.onUserInput({ data: 'z', now: after }, grid).visible).toBe(false)
    engine.reset()
    confirmChar(engine, grid, 'c', 800)
    for (let i = 0; i < 65; i += 1) {
      engine.onUserInput({ data: 'x', now: 900 + i }, grid)
    }
    expect(engine.hasPendingPredictions()).toBe(false)
    expect(engine.getOverlayState().visible).toBe(false)
  })
})
