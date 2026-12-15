import { describe, expect, it } from 'vitest'
import type { MutableGridCell, TerminalGridLine, TerminalGridSnapshot } from './contracts'
import { classifyPredictiveInput, isExcludedPredictiveEchoProgram } from './policy'
import { captureRowBaseline, simulateRowOps, type PredictionOp } from './row-ops'
import {
  buildPredictedCells,
  findFirstMatchingOpPrefix,
  isLiveRowUnchangedFromBaseline
} from './row-reconcile'
import { AdaptiveRttGate } from './rtt-gate'

type Cell = { char: string; width: number; dim: boolean }

function makeGrid(
  cols: number,
  rowText: string,
  cursorX: number,
  opts?: {
    dimStart?: number
    dimText?: string
    borderCol?: number
    dimBorder?: boolean
    wideCol?: number
    onReadCell?: () => void
  }
): TerminalGridSnapshot {
  const row: Cell[] = Array.from({ length: cols }, () => ({ char: ' ', width: 1, dim: false }))
  for (let i = 0; i < rowText.length && i < cols; i += 1) {
    row[i] = { char: rowText[i]!, width: 1, dim: false }
  }
  if (opts?.dimText && opts.dimStart !== undefined) {
    for (let i = 0; i < opts.dimText.length && opts.dimStart + i < cols; i += 1) {
      row[opts.dimStart + i] = { char: opts.dimText[i]!, width: 1, dim: true }
    }
  }
  if (opts?.borderCol !== undefined) {
    row[opts.borderCol] = { char: '│', width: 1, dim: opts.dimBorder === true }
  }
  if (opts?.wideCol !== undefined) {
    row[opts.wideCol] = { char: '漢', width: 2, dim: false }
    if (opts.wideCol + 1 < cols) {
      row[opts.wideCol + 1] = { char: '', width: 0, dim: false }
    }
  }
  const line: TerminalGridLine = {
    isWrapped: false,
    length: cols,
    readCell: (col: number, out: MutableGridCell): boolean => {
      opts?.onReadCell?.()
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
  return {
    cols,
    rows: 4,
    bufferType: 'normal',
    baseY: 0,
    viewportY: 0,
    cursorX,
    cursorY: 0,
    showCursor: true,
    getLine: (r) => (r === 0 ? line : null)
  }
}

function op(kind: PredictionOp['kind'], char = ''): PredictionOp {
  return { epoch: 1, inputSeq: null, createdAt: 0, kind, char, ackedAt: null }
}

describe('predictive-echo row model and RTT gate', () => {
  it('simulates mid-line insert right-shift and mid-line backspace left-shift while ignoring dim placeholders', () => {
    const baseline = captureRowBaseline(
      makeGrid(20, '│ > ab', 6, { dimStart: 6, dimText: 'Try', borderCol: 12 })
    )!

    // Mid-line insert shifts 'b' right into col 6 without touching trailing spaces.
    const afterInsert = simulateRowOps(baseline, [op('cursor-left'), op('insert', 'X')])!
    expect(afterInsert.cursorCol).toBe(6)
    expect(buildPredictedCells(baseline, afterInsert, 0)).toEqual([
      { row: 0, col: 5, char: 'X', kind: 'char' },
      { row: 0, col: 6, char: 'b', kind: 'char' }
    ])

    // Mid-line backspace deletes 'a' at col 4, shifting 'b' left to col 4 and erasing col 5.
    const afterMidBs = simulateRowOps(baseline, [op('cursor-left'), op('backspace')])!
    expect(afterMidBs.cursorCol).toBe(4)
    expect(buildPredictedCells(baseline, afterMidBs, 0)).toEqual([
      { row: 0, col: 4, char: 'b', kind: 'char' },
      { row: 0, col: 5, char: ' ', kind: 'erase' }
    ])
  })

  it('guards dimmed box borders, right-margin overflow, and wide-char edits and arrows', () => {
    // Dimmed border at cursor or destination col must never be overwritten or stepped onto.
    const dimBorder = captureRowBaseline(
      makeGrid(15, '│ > 1234567', 11, { borderCol: 12, dimBorder: true })
    )!
    expect(simulateRowOps(dimBorder, [op('insert', 'z')])).toBeNull()
    expect(simulateRowOps(dimBorder, [op('cursor-right')])).toBeNull()

    // Text in the final column (cols - 1) or far-right RPROMPT (>128 cols away) declines mid-line shift.
    const fullRight = captureRowBaseline(makeGrid(8, '$      Z', 2))!
    expect(simulateRowOps(fullRight, [op('insert', 'a')])).toBeNull()
    const farPromptRow = `$ ${' '.repeat(140)}RPROMPT`
    const farPrompt = captureRowBaseline(makeGrid(200, farPromptRow, 2))!
    expect(simulateRowOps(farPrompt, [op('insert', 'a')])).toBeNull()

    // Wide glyph blocks mid-line shift as well as left/right arrow stepping into continuation cells.
    const wideAfter = captureRowBaseline(makeGrid(15, '$ ', 4, { wideCol: 2 }))!
    expect(simulateRowOps(wideAfter, [op('cursor-left')])).toBeNull()
    const wideBefore = captureRowBaseline(makeGrid(15, '$ ', 2, { wideCol: 2 }))!
    expect(simulateRowOps(wideBefore, [op('cursor-right')])).toBeNull()
  })

  it('returns the earliest matching prefix, validates cursor-only ops, and short-circuits unreachable cursors', () => {
    const baseline = captureRowBaseline(makeGrid(20, '$ ', 2))!
    const ops = [op('insert', 'a'), op('insert', 'b'), op('backspace')]
    const liveA = makeGrid(20, '$ a', 3).getLine(0)!
    expect(findFirstMatchingOpPrefix(baseline, ops, liveA, 3)).toBe(1)

    // Unreachable live cursor (still at baseline col 2 during forward typing) reads zero live cells.
    let reads = 0
    const liveUnchanged = makeGrid(20, '$ ', 2, {
      onReadCell: () => {
        reads += 1
      }
    }).getLine(0)!
    expect(
      findFirstMatchingOpPrefix(baseline, [op('insert', 'a'), op('insert', 'b')], liveUnchanged, 2)
    ).toBe(0)
    expect(reads).toBe(0)

    // Net-zero op sequences (insert + backspace) must not self-confirm on an unchanged silent row.
    const pwBase = captureRowBaseline(makeGrid(20, 'Password: ', 10))!
    const pwUnchanged = makeGrid(20, 'Password: ', 10).getLine(0)!
    expect(
      findFirstMatchingOpPrefix(pwBase, [op('insert', 's'), op('backspace')], pwUnchanged, 10)
    ).toBe(0)

    // Cross-prompt rewrite ('> ' -> 'PW ') must not false-confirm a space at col 2.
    const promptBase = captureRowBaseline(makeGrid(20, '> ', 2))!
    const rewrittenPrompt = makeGrid(20, 'PW ', 3).getLine(0)!
    expect(findFirstMatchingOpPrefix(promptBase, [op('insert', ' ')], rewrittenPrompt, 3)).toBe(0)

    // Cursor-only ops still verify row content so a server redraw to "Error!" does not falsely match.
    const helloBase = captureRowBaseline(makeGrid(20, '$ hello', 7))!
    const leftOps = [op('cursor-left')]
    const leftSim = simulateRowOps(helloBase, leftOps)!
    const errorLine = makeGrid(20, 'Error!', 6).getLine(0)!
    expect(findFirstMatchingOpPrefix(helloBase, leftOps, errorLine, 6)).toBe(0)
    expect(isLiveRowUnchangedFromBaseline(helloBase, leftSim, errorLine, 7)).toBe(false)
    expect(
      isLiveRowUnchangedFromBaseline(helloBase, leftSim, makeGrid(20, '$ hello', 7).getLine(0)!, 7)
    ).toBe(true)
  })

  it('classifies input boundaries, normalizes excluded programs, and gates adaptive RTT up to 3s', () => {
    expect(classifyPredictiveInput('a')).toEqual({ kind: 'printable', char: 'a' })
    expect(classifyPredictiveInput('\x7f')).toEqual({ kind: 'backspace' })
    expect(classifyPredictiveInput('\x1b[D')).toEqual({ kind: 'cursor-left' })
    expect(classifyPredictiveInput('\r')).toEqual({ kind: 'boundary' })
    expect(classifyPredictiveInput('pasted')).toEqual({ kind: 'boundary' })

    const excluded = new Set(['vim', 'sudo', 'more'])
    expect(isExcludedPredictiveEchoProgram('/usr/bin/vim', excluded)).toBe(true)
    expect(isExcludedPredictiveEchoProgram('C:\\tools\\VIM.EXE', excluded)).toBe(true)
    expect(isExcludedPredictiveEchoProgram('C:\\Windows\\System32\\more.com', excluded)).toBe(true)
    expect(isExcludedPredictiveEchoProgram('-sudo', excluded)).toBe(true)
    expect(isExcludedPredictiveEchoProgram('claude', excluded)).toBe(false)

    const gate = new AdaptiveRttGate()
    gate.recordSample(12)
    expect(gate.isActive()).toBe(false)
    gate.recordSample(2_500)
    expect(gate.isActive()).toBe(true)
    for (let i = 0; i < 4; i += 1) {
      gate.recordSample(5)
    }
    expect(gate.isActive()).toBe(true)
    for (let i = 0; i < 20; i += 1) {
      gate.recordSample(5)
    }
    expect(gate.isActive()).toBe(false)
  })
})
