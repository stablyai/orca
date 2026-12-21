import { describe, expect, it } from 'vitest'
import { shownRowCount, textCollapses, visibleWithOverflow } from './list-overflow'

const rows = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

describe('a "Show N more" collapse', () => {
  it('never hides exactly one row', () => {
    expect([0, 1, 5, 6, 7].map((n) => visibleWithOverflow(rows(n), 5))).toEqual([
      { visible: [], hiddenCount: 0 },
      { visible: [0], hiddenCount: 0 },
      { visible: rows(5), hiddenCount: 0 },
      { visible: rows(6), hiddenCount: 0 },
      { visible: rows(5), hiddenCount: 2 }
    ])
    expect([0, 1, 5, 6, 7].map((n) => shownRowCount(n, 5))).toEqual([0, 1, 5, 6, 5])
  })

  it('shows the last row when rows kept past the limit leave only one hidden', () => {
    // Limit 2 keeps 0 and 1, row 3 is kept too, so only row 2 would hide.
    expect(visibleWithOverflow(rows(4), 2, (row) => row === 3)).toEqual({
      visible: rows(4),
      hiddenCount: 0
    })
    expect(visibleWithOverflow(rows(5), 2, (row) => row === 4)).toEqual({
      visible: [0, 1, 4],
      hiddenCount: 2
    })
  })

  it('collapses clamped text only when at least 3 lines would hide', () => {
    expect([3, 4, 5, 6, 20].map((lines) => textCollapses(lines, 3, 3))).toEqual([
      false,
      false,
      false,
      true,
      true
    ])
  })
})
