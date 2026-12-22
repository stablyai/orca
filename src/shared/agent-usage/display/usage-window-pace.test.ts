import { describe, expect, it } from 'vitest'
import { getUsageWindowPace } from './usage-window-pace'

const NOW = Date.parse('2026-12-21T12:00:00Z')
const HOUR = 3_600_000
const SESSION = 300

describe('getUsageWindowPace', () => {
  it('expects the remaining share to match the time left in the window', () => {
    // 2h of a 5h window left: 40% should remain at an even spend.
    const reading = getUsageWindowPace(
      { usedPercent: 60, windowMinutes: SESSION, resetsAt: NOW + 2 * HOUR },
      NOW
    )
    expect(reading).toEqual({
      remainingPercent: 40,
      expectedRemainingPercent: 40,
      pace: 'on_pace',
      resetPassed: false
    })
  })

  it('is under pace with more left than expected and over pace with less', () => {
    const window = { windowMinutes: SESSION, resetsAt: NOW + 2 * HOUR }
    expect(getUsageWindowPace({ ...window, usedPercent: 30 }, NOW).pace).toBe('under_pace')
    expect(getUsageWindowPace({ ...window, usedPercent: 90 }, NOW).pace).toBe('over_pace')
  })

  it('counts a gap of exactly the tolerance as on pace', () => {
    const window = { windowMinutes: SESSION, resetsAt: NOW + 2 * HOUR }
    expect(getUsageWindowPace({ ...window, usedPercent: 55 }, NOW).pace).toBe('on_pace')
    expect(getUsageWindowPace({ ...window, usedPercent: 65 }, NOW).pace).toBe('on_pace')
  })

  it('is on pace right after the window resets', () => {
    const reading = getUsageWindowPace(
      { usedPercent: 0, windowMinutes: SESSION, resetsAt: NOW + 5 * HOUR },
      NOW
    )
    expect(reading.expectedRemainingPercent).toBe(100)
    expect(reading.pace).toBe('on_pace')
  })

  it('treats a reset farther out than one window as a window that has not started', () => {
    const reading = getUsageWindowPace(
      { usedPercent: 0, windowMinutes: SESSION, resetsAt: NOW + 9 * HOUR },
      NOW
    )
    expect(reading.expectedRemainingPercent).toBe(100)
  })

  it('reports no pace once the reset time has passed', () => {
    const reading = getUsageWindowPace(
      { usedPercent: 95, windowMinutes: SESSION, resetsAt: NOW - 1 },
      NOW
    )
    expect(reading).toEqual({
      remainingPercent: 5,
      expectedRemainingPercent: null,
      pace: null,
      resetPassed: true
    })
  })

  it('reports no pace without a reset time or window length', () => {
    expect(
      getUsageWindowPace({ usedPercent: 10, windowMinutes: SESSION, resetsAt: null }, NOW).pace
    ).toBeNull()
    expect(
      getUsageWindowPace({ usedPercent: 10, windowMinutes: 0, resetsAt: NOW + HOUR }, NOW).pace
    ).toBeNull()
    expect(
      getUsageWindowPace({ usedPercent: 10, windowMinutes: SESSION, resetsAt: Number.NaN }, NOW)
        .pace
    ).toBeNull()
  })

  it('marks a passed reset even when the window length is unknown', () => {
    const unknownLength = { usedPercent: 30, windowMinutes: 0 }
    expect(getUsageWindowPace({ ...unknownLength, resetsAt: NOW - HOUR }, NOW)).toEqual({
      remainingPercent: 70,
      expectedRemainingPercent: null,
      pace: null,
      resetPassed: true
    })
    expect(getUsageWindowPace({ ...unknownLength, resetsAt: NOW + HOUR }, NOW).resetPassed).toBe(
      false
    )
  })

  it('rounds and clamps the remaining share like the usage bars', () => {
    const window = { windowMinutes: SESSION, resetsAt: NOW + HOUR }
    expect(getUsageWindowPace({ ...window, usedPercent: 20.5 }, NOW).remainingPercent).toBe(79)
    expect(getUsageWindowPace({ ...window, usedPercent: 140 }, NOW).remainingPercent).toBe(0)
    expect(getUsageWindowPace({ ...window, usedPercent: Number.NaN }, NOW).remainingPercent).toBe(0)
  })
})
