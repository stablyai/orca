import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits, RateLimitWindow } from '../rate-limits/rate-limit-types'
import { usageAfterReset } from './usage-after-reset'

const RESET = 1_800_000_000_000

function win(usedPercent: number, resetsAt: number | null): RateLimitWindow {
  return { usedPercent, windowMinutes: 300, resetsAt, resetDescription: '2:32 PM' }
}

describe('usageAfterReset', () => {
  it('zeroes only the limits whose reset passed, without touching the reading', () => {
    const reading: ProviderRateLimits = {
      provider: 'antigravity',
      session: win(100, RESET),
      weekly: win(35, RESET + 2),
      monthly: win(60, null),
      buckets: [
        { ...win(80, RESET), name: 'gemini-5h' },
        { ...win(90, RESET + 2), name: '3p-5h' }
      ],
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }
    const raw = structuredClone(reading)

    expect(usageAfterReset(reading, RESET - 1)).toBe(reading)
    for (const now of [RESET, RESET + 1]) {
      const shown = usageAfterReset(reading, now)
      expect(shown).toEqual({
        ...raw,
        session: { usedPercent: 0, windowMinutes: 300, resetsAt: RESET, resetDescription: null },
        buckets: [
          {
            name: 'gemini-5h',
            usedPercent: 0,
            windowMinutes: 300,
            resetsAt: RESET,
            resetDescription: null
          },
          raw.buckets?.[1]
        ]
      })
      expect(shown).not.toHaveProperty('fableWeekly')
      expect(usageAfterReset(shown, now)).toBe(shown)
    }
    expect(reading).toEqual(raw)
  })
})
