import { describe, expect, it } from 'vitest'
import { floatingRowBounds } from './floating-drag-row-contract'

const ROW = { grabX: 100, grabY: 60, width: 336, height: 166 }

describe('floatingRowBounds', () => {
  it('keeps the grabbed spot under the pointer on every monitor and zoom', () => {
    // A 2x main display with two 1x displays above it, so their coordinates are negative.
    expect(floatingRowBounds({ x: 43, y: 366 }, ROW, 1)).toEqual({
      x: -57,
      y: 306,
      width: 336,
      height: 166
    })
    expect(floatingRowBounds({ x: 1500, y: -700 }, ROW, 1)).toEqual({
      x: 1400,
      y: -760,
      width: 336,
      height: 166
    })
    expect(floatingRowBounds({ x: -1700, y: -1430 }, ROW, 1)).toEqual({
      x: -1800,
      y: -1490,
      width: 336,
      height: 166
    })
    expect(floatingRowBounds({ x: 500, y: 400 }, ROW, 1.2)).toEqual({
      x: 380,
      y: 328,
      width: 404,
      height: 200
    })
  })
})
