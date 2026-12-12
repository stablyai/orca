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
  expect([...blocked]).toEqual([
    [session, weekly],
    [fableWeekly, weekly]
  ])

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

it('never dims a spent window that frees up last, and lets every spent window block', () => {
  // Equal resets: the longer spent window frees up last and the shorter one blocks nothing.
  const tiedSession = win(100, 300, 3 * HOUR)
  const tiedWeekly = win(100, 10_080, 3 * HOUR)
  const tied = getBlockedUsageWindows(limits({ session: tiedSession, weekly: tiedWeekly }))
  expect([...tied]).toEqual([[tiedSession, tiedWeekly]])

  // A spent 5h blocks a month ending first, even when the spent weekly's reset is unknown.
  const session = win(100, 300, 4 * HOUR)
  const weekly = win(100, 10_080, null)
  const monthly = win(0, 43_200, 3 * HOUR)
  const mixed = getBlockedUsageWindows(
    limits({ provider: 'opencode-go', session, weekly, monthly })
  )
  expect([...mixed]).toEqual([
    [session, weekly],
    [monthly, session]
  ])
})

it('blocks Fable under a spent account window, but a spent Fable blocks nothing', () => {
  const session = win(0, 300, 3 * HOUR)
  const weekly = win(100, 10_080, 52 * HOUR)
  const fableWeekly = win(100, 10_080, 20 * HOUR)
  expect(getBlockedUsageWindows(limits({ weekly, fableWeekly })).get(fableWeekly)).toBe(weekly)

  const openWeekly = win(40, 10_080, 20 * HOUR)
  const lateFable = win(100, 10_080, 60 * HOUR)
  expect(
    getBlockedUsageWindows(limits({ session, weekly: openWeekly, fableWeekly: lateFable })).size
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
  // A spent window with no reset or length can't be placed, so it neither blocks nor hides one.
  const unplaced = { ...pool('Claude and GPT', 100, 0, 0), resetsAt: null }
  const p = limits({
    provider: 'antigravity',
    buckets: [claude5h, unplaced, claudeWeek, gemini5h, geminiWeek]
  })
  expect([...getBlockedUsageWindows(p)]).toEqual([[claude5h, claudeWeek]])
})
