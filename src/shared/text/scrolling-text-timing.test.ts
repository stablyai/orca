import { describe, expect, it } from 'vitest'
import {
  SCROLLING_TEXT_SPEED_PX_PER_SECOND,
  scrollingTextCycleMs,
  scrollingTextTravelMs
} from './scrolling-text-timing'

describe('scrollingTextCycleMs', () => {
  it('scales the travel time with the overflow distance', () => {
    expect(scrollingTextTravelMs(0)).toBe(0)
    expect(scrollingTextTravelMs(SCROLLING_TEXT_SPEED_PX_PER_SECOND)).toBe(1000)
    expect(scrollingTextTravelMs(-5)).toBe(0)
  })

  it('keeps the cycle at least the travel time so the label stays readable', () => {
    const distance = 400
    const cycle = scrollingTextCycleMs(distance)
    expect(cycle).toBeGreaterThanOrEqual(scrollingTextTravelMs(distance))
    expect(cycle).toBeGreaterThan(scrollingTextCycleMs(distance / 2))
  })
})
