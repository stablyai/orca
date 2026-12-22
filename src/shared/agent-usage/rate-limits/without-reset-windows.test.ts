import { describe, expect, it } from 'vitest'
import {
  demandReadingShowsRoom,
  evaluatePayerDemand
} from '../../agent-accounts/next-account-in-order'
import {
  mergeWithPreviousRateLimits,
  withoutResetWindows as reexportedWithoutResetWindows
} from '../../../main/rate-limits/service/service-result-policy'
import type { ProviderRateLimits, RateLimitBucket, RateLimitWindow } from './rate-limit-types'
import { withoutResetWindows, withoutResetWindowsForSummary } from './without-reset-windows'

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
    expect(withoutResetWindowsForSummary(raw, RESET - 1)).toBe(raw)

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

  it('suppresses Antigravity summary only when raw Gemini existed and none remains, while preserving 3P detail, 3P demand and 3P-only accounts', () => {
    const geminiExpired = bucket('Gemini 5h', 100, RESET, {
      id: 'gemini-5h',
      group: 'Gemini'
    })
    const geminiCurrent = bucket('Gemini Weekly', 40, RESET + 5 * DAY, {
      id: 'gemini-weekly',
      group: 'Gemini',
      windowMinutes: 10_080
    })
    const thirdPartyCurrent = bucket('3P Weekly', 20, RESET + 5 * DAY, {
      id: '3p-weekly',
      group: 'Claude/GPT',
      windowMinutes: 10_080
    })
    const mixed: ProviderRateLimits = {
      provider: 'antigravity',
      session: geminiExpired,
      weekly: win(35, null, 10_080),
      buckets: [geminiExpired, thirdPartyCurrent],
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }

    const detail = withoutResetWindows(mixed, RESET)
    expect(detail.session).toBeNull()
    expect(detail.weekly).toBe(mixed.weekly)
    expect(detail.buckets).toEqual([thirdPartyCurrent])
    expect(detail.buckets?.[0]).toBe(thirdPartyCurrent)

    const summary = withoutResetWindowsForSummary(mixed, RESET)
    expect(summary.session).toBeNull()
    expect(summary.weekly).toBeNull()
    expect(summary.buckets).toEqual([])

    const demand3p = { provider: 'antigravity' as const, scope: '3p' as const }
    const demandGemini = { provider: 'antigravity' as const, scope: 'gemini' as const }
    expect(evaluatePayerDemand(demand3p, mixed, RESET, { staleMs: HOUR }).status).toBe('room')
    expect(demandReadingShowsRoom(mixed, demand3p, RESET)).toBe(true)
    expect(evaluatePayerDemand(demandGemini, mixed, RESET, { staleMs: HOUR }).status).toBe(
      'unknown'
    )
    expect(demandReadingShowsRoom(mixed, demandGemini, RESET)).toBe(false)

    // Mixed account with one surviving Gemini bucket still keeps summary rollups and surviving buckets.
    const mixedPartial: ProviderRateLimits = {
      ...mixed,
      weekly: geminiCurrent,
      buckets: [geminiExpired, geminiCurrent, thirdPartyCurrent]
    }
    const summaryPartial = withoutResetWindowsForSummary(mixedPartial, RESET)
    expect(summaryPartial.session).toBeNull()
    expect(summaryPartial.weekly).toBe(geminiCurrent)
    expect(summaryPartial.buckets).toEqual([geminiCurrent, thirdPartyCurrent])

    // Genuine 3P-only account is preserved in both detail and summary.
    const threePOnly: ProviderRateLimits = {
      provider: 'antigravity',
      session: null,
      weekly: thirdPartyCurrent,
      buckets: [thirdPartyCurrent],
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }
    expect(withoutResetWindows(threePOnly, RESET)).toBe(threePOnly)
    expect(withoutResetWindowsForSummary(threePOnly, RESET)).toBe(threePOnly)
  })

  it('re-exports from service-result-policy and prunes elapsed windows on stale merge after reset', () => {
    expect(reexportedWithoutResetWindows).toBe(withoutResetWindows)

    const previous: ProviderRateLimits = {
      provider: 'claude',
      session: win(100, RESET, 300),
      weekly: win(35, RESET + 5 * DAY, 10_080),
      updatedAt: RESET - 60_000,
      error: null,
      status: 'ok'
    }
    const freshError: ProviderRateLimits = {
      provider: 'claude',
      session: null,
      weekly: null,
      updatedAt: RESET,
      error: 'network error',
      status: 'error',
      usageMetadata: { failureKind: 'network' }
    }

    const mergedPartial = mergeWithPreviousRateLimits(freshError, previous, RESET)
    expect(mergedPartial.status).toBe('error')
    expect(mergedPartial.session).toBeNull()
    expect(mergedPartial.weekly).toBe(previous.weekly)

    const allExpiredPrev: ProviderRateLimits = { ...previous, weekly: null }
    expect(mergeWithPreviousRateLimits(freshError, allExpiredPrev, RESET)).toBe(freshError)
  })
})
