import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits, RateLimitWindow } from './rate-limit-types'
import {
  getBlockedUsageWindows,
  rateLimitShowsRoom,
  rateLimitSpentUntil
} from './rate-limit-spent-windows'

const RESET_AT = 1_800_000_000_000

function makeWindow(usedPercent: number, windowMinutes: number): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt: RESET_AT,
    resetDescription: null
  }
}

function makeLimits(overrides: Partial<ProviderRateLimits>): ProviderRateLimits {
  return {
    provider: 'zcode',
    session: null,
    weekly: null,
    updatedAt: 1_799_999_000_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

describe('rate-limit-spent-windows ZCode MCP monthly exclusion', () => {
  it('ignores a spent ZCode monthly MCP quota when session and weekly have room', () => {
    const limits = makeLimits({
      provider: 'zcode',
      session: makeWindow(40, 300),
      weekly: makeWindow(25, 10_080),
      monthly: makeWindow(100, 43_200)
    })

    expect(rateLimitSpentUntil(limits)).toBeUndefined()
    expect(rateLimitShowsRoom(limits)).toBe(true)
    expect(getBlockedUsageWindows(limits).size).toBe(0)
  })

  it('does not treat a ZCode reading with only monthly MCP quota as showing model room', () => {
    const limits = makeLimits({
      provider: 'zcode',
      monthly: makeWindow(20, 43_200)
    })

    expect(rateLimitSpentUntil(limits)).toBeUndefined()
    expect(rateLimitShowsRoom(limits)).toBe(false)
  })

  it('still treats a spent monthly quota as blocking for non-ZCode providers', () => {
    const limits = makeLimits({
      provider: 'claude',
      session: makeWindow(40, 300),
      monthly: makeWindow(100, 43_200)
    })

    expect(rateLimitSpentUntil(limits)).toBe(RESET_AT)
    expect(rateLimitShowsRoom(limits)).toBe(false)
  })
})
