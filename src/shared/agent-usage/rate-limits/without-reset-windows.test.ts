import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits, RateLimitBucket, RateLimitWindow } from './rate-limit-types'
import { withoutResetWindows } from './without-reset-windows'

const RESET = 1_800_000_000_000
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

const win = (
  usedPercent: number,
  resetsAt: number | null,
  windowMinutes = 300
): RateLimitWindow => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

const bucket = (
  name: string,
  usedPercent: number,
  resetsAt: number | null,
  extra: Partial<RateLimitBucket> = {}
): RateLimitBucket => ({
  ...win(usedPercent, resetsAt, extra.windowMinutes ?? 300),
  name,
  ...extra
})

describe('withoutResetWindows', () => {
  it('filters windows at reset and after, preserves identity before reset, and never mutates raw input', () => {
    const raw: ProviderRateLimits = {
      provider: 'claude',
      session: win(100, RESET, 300),
      weekly: win(35, RESET + 5 * DAY, 10_080),
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }

    expect(withoutResetWindows(raw, RESET - 1)).toBe(raw)

    for (const now of [RESET, RESET + 1]) {
      const projected = withoutResetWindows(raw, now)
      expect(projected).not.toBe(raw)
      expect(projected.session).toBeNull()
      expect(projected.weekly).toBe(raw.weekly)
      expect(raw.session?.usedPercent).toBe(100)
    }
  })

  it('drops all elapsed windows across every field including 0% and unknown durations, while keeping unknown resets', () => {
    const zeroElapsed = win(0, RESET, 0)
    const unknownReset = win(100, null, 10_080)
    const invalidReset = win(50, Number.NaN, 300)
    const allElapsed: ProviderRateLimits = {
      provider: 'claude',
      session: zeroElapsed,
      weekly: win(0, RESET, 10_080),
      fableWeekly: win(10, RESET, 10_080),
      monthly: win(0, RESET, 0),
      buckets: [bucket('Model A', 0, RESET, { windowMinutes: 0 })],
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }

    expect(withoutResetWindows(allElapsed, RESET - 1)).toBe(allElapsed)
    const cleared = withoutResetWindows(allElapsed, RESET)
    expect(cleared.session).toBeNull()
    expect(cleared.weekly).toBeNull()
    expect(cleared.fableWeekly).toBeNull()
    expect(cleared.monthly).toBeNull()
    expect(cleared.buckets).toEqual([])
    expect(allElapsed.buckets).toHaveLength(1)

    const resetless: ProviderRateLimits = {
      provider: 'claude',
      session: invalidReset,
      weekly: unknownReset,
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }
    expect(withoutResetWindows(resetless, RESET + DAY)).toBe(resetless)
  })
})
