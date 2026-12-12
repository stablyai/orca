import { expect, it } from 'vitest'
import { getBlockedUsageWindows } from './rate-limit-spent-windows'
import type { ProviderRateLimits, RateLimitBucket, RateLimitWindow } from './rate-limit-types'

const HOUR = 3_600_000

function win(usedPercent: number, windowMinutes: number, resetsAt: number | null): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function limits(overrides: Partial<ProviderRateLimits>): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null,
    status: 'ok',
    ...overrides
  }
}

it('blocks windows that reset before a spent longer window, never the longer one', () => {
  const session = win(0, 300, 3 * HOUR)
  const weekly = win(100, 10_080, 52 * HOUR)
  const fableWeekly = win(30, 10_080, 20 * HOUR)
  const blocked = getBlockedUsageWindows(limits({ session, weekly, fableWeekly }))
  expect([...blocked]).toEqual([[session, weekly]])

  const freshSession = win(0, 300, null)
  expect([...getBlockedUsageWindows(limits({ session: freshSession, weekly }))]).toEqual([
    [freshSession, weekly]
  ])

  // A known reset outlasts a spent window whose reset is unknown but shorter.
  const resetlessSpentSession = win(100, 300, null)
  expect([...getBlockedUsageWindows(limits({ session: resetlessSpentSession, weekly }))]).toEqual([
    [resetlessSpentSession, weekly]
  ])

  const spentSession = win(100, 300, 3 * HOUR)
  const openWeekly = win(40, 10_080, 52 * HOUR)
  expect(getBlockedUsageWindows(limits({ session: spentSession, weekly: openWeekly })).size).toBe(0)

  const spentFable = win(100, 10_080, 60 * HOUR)
  expect(
    getBlockedUsageWindows(limits({ session, weekly: openWeekly, fableWeekly: spentFable })).size
  ).toBe(0)
})

it('blocks nothing while overage carries turns', () => {
  const p = limits({
    session: win(0, 300, 3 * HOUR),
    weekly: win(100, 10_080, 52 * HOUR),
    extraUsage: {
      enabled: true,
      disabledReason: null,
      resetsAt: null,
      unit: 'currency',
      balance: 10,
      currencyCode: 'USD',
      spent: 5,
      spendLimit: 15,
      spentPercent: 33
    }
  })
  expect(getBlockedUsageWindows(p).size).toBe(0)
})

it('blocks within each grouped pool independently', () => {
  const pool = (
    group: string,
    used: number,
    minutes: number,
    resetsAt: number
  ): RateLimitBucket => ({
    ...win(used, minutes, resetsAt),
    name: `${group} ${minutes}`,
    group
  })
  const claude5h = pool('Claude and GPT', 0, 300, 2 * HOUR)
  const claudeWeek = pool('Claude and GPT', 100, 10_080, 47 * HOUR)
  const gemini5h = pool('Gemini', 0, 300, 2 * HOUR)
  const geminiWeek = pool('Gemini', 20, 10_080, 47 * HOUR)
  const p = limits({
    provider: 'antigravity',
    buckets: [claude5h, claudeWeek, gemini5h, geminiWeek]
  })
  expect([...getBlockedUsageWindows(p)]).toEqual([[claude5h, claudeWeek]])
})
