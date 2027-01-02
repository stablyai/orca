import { describe, expect, it } from 'vitest'
import { computeUsagePace, resolveUsageWindowDurationMs } from './usage-pace'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

describe('resolveUsageWindowDurationMs', () => {
  it('resolves standard windowMinutes and explicit duration fields with precedence', () => {
    expect(resolveUsageWindowDurationMs({ windowMinutes: 300, resetsAt: NOW + HOUR })).toBe(
      5 * HOUR
    )
    expect(resolveUsageWindowDurationMs({ windowMinutes: 1_440, resetsAt: NOW + HOUR })).toBe(DAY)
    expect(resolveUsageWindowDurationMs({ windowMinutes: 10_080, resetsAt: NOW + DAY })).toBe(
      7 * DAY
    )
    expect(
      resolveUsageWindowDurationMs({
        windowMinutes: 300,
        windowSeconds: 7_200,
        resetsAt: NOW + HOUR
      })
    ).toBe(2 * HOUR)
    expect(
      resolveUsageWindowDurationMs({
        windowMinutes: 300,
        windowSeconds: 7_200,
        windowDurationMs: 90 * MIN,
        resetsAt: NOW + HOUR
      })
    ).toBe(90 * MIN)
  })

  it('returns null when duration is missing, zero, negative, or non-finite', () => {
    expect(resolveUsageWindowDurationMs({ windowMinutes: 0, resetsAt: NOW + HOUR })).toBeNull()
    expect(resolveUsageWindowDurationMs({ windowMinutes: -300, resetsAt: NOW + HOUR })).toBeNull()
    expect(
      resolveUsageWindowDurationMs({ windowMinutes: Number.NaN, resetsAt: NOW + HOUR })
    ).toBeNull()
    expect(resolveUsageWindowDurationMs({ resetsAt: NOW + HOUR })).toBeNull()
  })
})

describe('computeUsagePace', () => {
  it('computes 5h session window pace in Used and Remaining modes', () => {
    const window = {
      usedPercent: 60,
      windowMinutes: 300,
      resetsAt: NOW + 3 * HOUR
    }

    const used = computeUsagePace(window, NOW, 'used')
    expect(used).toEqual({
      elapsedRatio: 0.4,
      markerPercent: 40,
      expectedPercent: 40,
      expectedUsedPercent: 40,
      deltaPercent: 20,
      status: 'ahead'
    })

    const remaining = computeUsagePace(window, NOW, 'remaining')
    expect(remaining).toEqual({
      elapsedRatio: 0.4,
      markerPercent: 60,
      expectedPercent: 60,
      expectedUsedPercent: 40,
      deltaPercent: 20,
      status: 'ahead'
    })
  })

  it('computes 7d weekly window pace with behind and on-pace statuses', () => {
    const weeklyBehind = computeUsagePace(
      {
        usedPercent: 25,
        windowMinutes: 10_080,
        resetsAt: NOW + 3.5 * DAY
      },
      NOW,
      'used'
    )
    expect(weeklyBehind).toEqual({
      elapsedRatio: 0.5,
      markerPercent: 50,
      expectedPercent: 50,
      expectedUsedPercent: 50,
      deltaPercent: 25,
      status: 'behind'
    })

    const weeklyOnPaceRemaining = computeUsagePace(
      {
        usedPercent: 50,
        windowMinutes: 10_080,
        resetsAt: NOW + 3.5 * DAY
      },
      NOW,
      'remaining'
    )
    expect(weeklyOnPaceRemaining).toEqual({
      elapsedRatio: 0.5,
      markerPercent: 50,
      expectedPercent: 50,
      expectedUsedPercent: 50,
      deltaPercent: 0,
      status: 'on-pace'
    })
  })

  it('supports daily/24h and explicit windowDurationMs/windowSeconds payloads', () => {
    const daily = computeUsagePace(
      { usedPercent: 10, windowMinutes: 1_440, resetsAt: NOW + 18 * HOUR },
      NOW,
      'used'
    )
    expect(daily?.markerPercent).toBe(25)
    expect(daily?.expectedPercent).toBe(25)
    expect(daily?.status).toBe('behind')
    expect(daily?.deltaPercent).toBe(15)

    const bySeconds = computeUsagePace(
      { usedPercent: 80, windowSeconds: 3_600, resetsAt: NOW + 15 * MIN },
      NOW,
      'used'
    )
    expect(bySeconds?.markerPercent).toBe(75)
    expect(bySeconds?.status).toBe('ahead')
    expect(bySeconds?.deltaPercent).toBe(5)

    const byMs = computeUsagePace(
      { windowDurationMs: 10 * HOUR, resetsAt: NOW + 2 * HOUR },
      NOW,
      'remaining'
    )
    expect(byMs).toEqual({
      elapsedRatio: 0.8,
      markerPercent: 20,
      expectedPercent: 20,
      expectedUsedPercent: 80,
      deltaPercent: null,
      status: null
    })
  })

  it('returns null when reset time is missing, expired, or window duration is unknown', () => {
    expect(
      computeUsagePace({ usedPercent: 0, windowMinutes: 300, resetsAt: null }, NOW, 'used')
    ).toBeNull()
    expect(
      computeUsagePace({ usedPercent: 0, windowMinutes: 300, resetsAt: undefined }, NOW, 'used')
    ).toBeNull()
    expect(
      computeUsagePace({ usedPercent: 40, windowMinutes: 300, resetsAt: NOW }, NOW, 'used')
    ).toBeNull()
    expect(
      computeUsagePace({ usedPercent: 40, windowMinutes: 300, resetsAt: NOW - 1_000 }, NOW, 'used')
    ).toBeNull()
    expect(
      computeUsagePace({ usedPercent: 40, windowMinutes: 0, resetsAt: NOW + HOUR }, NOW, 'used')
    ).toBeNull()
    expect(computeUsagePace(null, NOW, 'used')).toBeNull()
    expect(
      computeUsagePace({ usedPercent: 40, windowMinutes: 300, resetsAt: NOW + HOUR }, Number.NaN)
    ).toBeNull()
  })

  it('clamps elapsedRatio to [0, 1] when resetsAt exceeds windowDurationMs', () => {
    const skewedUsed = computeUsagePace(
      {
        usedPercent: 10,
        windowMinutes: 300,
        resetsAt: NOW + 6 * HOUR
      },
      NOW,
      'used'
    )
    expect(skewedUsed).toEqual({
      elapsedRatio: 0,
      markerPercent: 0,
      expectedPercent: 0,
      expectedUsedPercent: 0,
      deltaPercent: 10,
      status: 'ahead'
    })

    const skewedRemaining = computeUsagePace(
      {
        usedPercent: 10,
        windowMinutes: 300,
        resetsAt: NOW + 6 * HOUR
      },
      NOW,
      'remaining'
    )
    expect(skewedRemaining).toEqual({
      elapsedRatio: 0,
      markerPercent: 100,
      expectedPercent: 100,
      expectedUsedPercent: 0,
      deltaPercent: 10,
      status: 'ahead'
    })

    const almostReset = computeUsagePace(
      {
        usedPercent: 100,
        windowMinutes: 300,
        resetsAt: NOW + 1
      },
      NOW,
      'used'
    )
    expect(almostReset?.elapsedRatio).toBeGreaterThan(0.999)
    expect(almostReset?.elapsedRatio).toBeLessThanOrEqual(1)
    expect(almostReset?.expectedPercent).toBe(100)
    expect(almostReset?.status).toBe('on-pace')
  })
})
