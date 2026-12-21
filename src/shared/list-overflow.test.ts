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

  it('collapses clamped text only when hidden height is at least 3 line-heights', () => {
    expect([3, 4, 5, 6, 20].map((lines) => textCollapses(lines * 19, 3 * 19, 19))).toEqual([
      false,
      false,
      false,
      true,
      true
    ])
    // Four 1-line paragraphs (4*19 + 3*10 = 106px) and 5 lines with a blank line (5*19 + 10 = 105px)
    // hide 49px and 48px under a 57px cap, both less than 3 * 19 = 57px.
    expect(textCollapses(4 * 19 + 3 * 10, 3 * 19, 19)).toBe(false)
    expect(textCollapses(5 * 19 + 10, 3 * 19, 19)).toBe(false)
    // Just below vs at the 3-line hidden threshold (56px vs 57px hidden).
    expect(textCollapses(113, 57, 19)).toBe(false)
    expect(textCollapses(114, 57, 19)).toBe(true)
    // Fractional scaled line height (21 * 1.4 = 29.4) where float division yields 2.9999999999999996 hidden lines.
    const scaled = 21 * 1.4
    expect(textCollapses(5 * scaled, 3 * scaled, scaled)).toBe(false)
    expect(textCollapses(6 * scaled, 3 * scaled, scaled)).toBe(true)
  })
})
