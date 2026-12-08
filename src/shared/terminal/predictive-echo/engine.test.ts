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

  clear(row: number, startCol: number, endCol = this.cols): void {
    const line = this.ensure(row)
    for (let c = startCol; c < Math.min(endCol, this.cols); c += 1) {
      line[c] = { char: ' ', width: 1, dim: false }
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
      readCell: (col: number, out: MutableGridCell): boolean => {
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

describe('PredictiveEchoEngine', () => {
  it('never leaks passwords across silent, net-zero, masked-star, or in-place rewritten prompts', () => {
    // 1) Silent prompt + insert/backspace net-zero pair + unrelated spinner redraw must stay tentative.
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

    // 2) Masked prompt with hint suffix: s+BS+'*' or shifting suffix chars on '*' must not promote.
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
    rwGrid.setRow(0, '$ ')
    rwGrid.cursorX = 2
    const rwEngine = new PredictiveEchoEngine({ mode: 'always' })
    rwEngine.onUserInput({ data: 'a', now: 0 }, rwGrid)
    rwGrid.echo('a')
    rwEngine.reconcile(rwGrid, 100)
    rwGrid.clear(0, 0)
    rwGrid.setRow(0, 'PW ')
    rwGrid.cursorX = 3
    expect(rwEngine.onUserInput({ data: 's', now: 110 }, rwGrid).visible).toBe(false)
    rwGrid.clear(0, 0)
    rwGrid.setRow(0, '$ ')
    rwGrid.cursorX = 2
    rwEngine.reset()
    rwEngine.onUserInput({ data: 'a', now: 200 }, rwGrid)
    rwGrid.echo('a')
    rwEngine.reconcile(rwGrid, 280)
    expect(rwEngine.onUserInput({ data: 'b', now: 290 }, rwGrid).visible).toBe(true)
    rwGrid.clear(0, 0)
    rwGrid.setRow(0, 'PW ')
    rwGrid.cursorX = 3
    expect(rwEngine.onUserInput({ data: 's', now: 300 }, rwGrid).visible).toBe(false)

    // 4) TUI field-label swap (label-only while pending AND batched with echo) invalidates.
    const formGrid = new FakeGrid()
    formGrid.setRow(1, 'Username')
    formGrid.setRow(2, '> ')
    formGrid.cursorY = 2
    formGrid.cursorX = 2
    const formEngine = new PredictiveEchoEngine({ mode: 'always' })
    formEngine.onUserInput({ data: 'a', now: 0 }, formGrid)
    formGrid.echo('a')
    formEngine.reconcile(formGrid, 80)
    formEngine.onUserInput({ data: '\x7f', now: 100 }, formGrid)
    // Label rewrite arrives BEFORE the Backspace echo: unchanged-row reconcile must invalidate.
    formGrid.clear(1, 0)
    formGrid.setRow(1, 'Password')
    expect(formEngine.reconcile(formGrid, 130).visible).toBe(false)
    expect(formEngine.onUserInput({ data: 's', now: 140 }, formGrid).visible).toBe(false)
    // Batched Backspace echo + label rewrite in one frame must also invalidate.
    formGrid.clear(1, 0)
    formGrid.clear(2, 0)
    formGrid.setRow(1, 'Username')
    formGrid.setRow(2, '> ')
    formGrid.cursorX = 2
    formEngine.reset()
    formEngine.onUserInput({ data: 'a', now: 200 }, formGrid)
    formGrid.echo('a')
    formEngine.reconcile(formGrid, 280)
    formEngine.onUserInput({ data: '\x7f', now: 300 }, formGrid)
    formGrid.clear(2, 2, 3)
    formGrid.cursorX = 2
    formGrid.clear(1, 0)
    formGrid.setRow(1, 'Password')
    formEngine.reconcile(formGrid, 360)
    expect(formEngine.onUserInput({ data: 's', now: 400 }, formGrid).visible).toBe(false)

    // 5) Bottom-row scroll advancing baseY invalidates both idle (no reconcile) and pending state.
    const scrollGrid = new FakeGrid()
    scrollGrid.setRow(0, '$ ')
    scrollGrid.cursorX = 2
    const scrollEngine = new PredictiveEchoEngine({ mode: 'always' })
    scrollEngine.onUserInput({ data: 'a', now: 0 }, scrollGrid)
    scrollGrid.echo('a')
    scrollEngine.reconcile(scrollGrid, 100)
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

  it('promotes an in-flight burst when char 1 confirms and reconciles batched echoes', () => {
    const grid = new FakeGrid()
    grid.setRow(0, '$ ')
    grid.cursorX = 2
    const engine = new PredictiveEchoEngine({ mode: 'always' })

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

    grid.echo('it')
    expect(engine.reconcile(grid, 220).visible).toBe(false)
    expect(engine.getNextDeadlineAt()).toBeNull()
  })

  it('keeps predictions intact across unrelated TUI spinners and confirms across vertical shifts', () => {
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

    // Clear old row and shift prompt down 1 row (same empty context rows above) -> confirms & stays warm.
    grid.clear(3, 0)
    grid.setRow(4, '│ > hi')
    grid.setRow(4, '│', 14, true)
    grid.cursorY = 4
    grid.cursorX = 6
    expect(engine.reconcile(grid, 350).visible).toBe(false)
    expect(engine.onUserInput({ data: '!', now: 360 }, grid).visible).toBe(true)
  })

  it('keeps overlay hidden over scrollback when mode or style changes and respects exclusions', () => {
    const grid = new FakeGrid()
    grid.setRow(0, '$ ')
    grid.cursorX = 2
    const engine = new PredictiveEchoEngine({ mode: 'always' })

    engine.onUserInput({ data: 'a', now: 0 }, grid)
    grid.echo('a')
    engine.reconcile(grid, 100)
    expect(engine.onUserInput({ data: 'b', now: 110 }, grid).visible).toBe(true)

    // Scroll into history, then toggle style and mode -> overlay must stay hidden.
    grid.baseY = 20
    grid.viewportY = 10
    expect(engine.expireStale(120, grid).visible).toBe(false)
    expect(engine.setStyle('dim').visible).toBe(false)
    expect(engine.setMode('auto').visible).toBe(false)
    expect(engine.setMode('always').visible).toBe(false)

    // Excluded program clears active overlay and drops confidence; agent name stays eligible.
    grid.viewportY = 20
    grid.setRow(20, '$ ')
    grid.cursorX = 2
    engine.reset()
    engine.onUserInput({ data: 'a', now: 200 }, grid)
    grid.echo('a')
    engine.reconcile(grid, 300)
    expect(engine.onUserInput({ data: 'b', now: 305 }, grid).visible).toBe(true)
    expect(engine.setForegroundProgram('/usr/bin/vim').visible).toBe(false)
    expect(engine.onUserInput({ data: 'c', now: 310 }, grid).visible).toBe(false)
    engine.setForegroundProgram('claude')
    expect(engine.onUserInput({ data: 'q', now: 400 }, grid).visible).toBe(false)
    grid.echo('q')
    engine.reconcile(grid, 500)
    expect(engine.onUserInput({ data: 'w', now: 510 }, grid).visible).toBe(true)
  })

  it('tightens expiry on InputAck without poisoning later seqs and enforces pending op cap', () => {
    const grid = new FakeGrid(80, 5)
    grid.setRow(0, '$ ')
    grid.cursorX = 2
    const engine = new PredictiveEchoEngine({ mode: 'always' })

    engine.onUserInput({ data: 'a', now: 0, inputSeq: 1 }, grid)
    grid.echo('a')
    engine.reconcile(grid, 100)

    // Late high ack seq must not pre-ack future ops after a stream sequence reset.
    engine.noteInputAck(500, 110)
    engine.onUserInput({ data: 'b', now: 120, inputSeq: 2 }, grid)
    const before = engine.getNextDeadlineAt()!
    expect(before).toBeGreaterThanOrEqual(620)
    engine.noteInputAck(2, 200)
    const after = engine.getNextDeadlineAt()!
    expect(after).toBeLessThan(before)
    // Typing past an overdue ack deadline without a prior expireStale tick still demotes to tentative.
    expect(engine.onUserInput({ data: 'z', now: after }, grid).visible).toBe(false)

    engine.reset()
    engine.onUserInput({ data: 'c', now: 500 }, grid)
    grid.echo('c')
    engine.reconcile(grid, 600)
    for (let i = 0; i < 65; i += 1) {
      engine.onUserInput({ data: 'x', now: 700 + i }, grid)
    }
    expect(engine.hasPendingPredictions()).toBe(false)
    expect(engine.getOverlayState().visible).toBe(false)
  })
})
