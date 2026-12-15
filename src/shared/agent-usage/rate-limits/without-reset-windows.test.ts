import { expect, it } from 'vitest'
import { getUsageWindowSections } from '../display/usage-provider-windows'
import type { ProviderRateLimits, RateLimitBucket, RateLimitWindow } from './rate-limit-types'
import { withoutResetWindows } from './without-reset-windows'

const NOW = Date.UTC(2026, 11, 14, 12, 0, 0)
const PAST = NOW - 60_000
const FUTURE = NOW + 60 * 60_000

function win(usedPercent: number, windowMinutes: number, resetsAt: number | null): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function bucket(
  id: string,
  group: string,
  usedPercent: number,
  windowMinutes: number,
  resetsAt: number | null
): RateLimitBucket {
  return {
    id,
    name: `${group} · ${windowMinutes === 300 ? '5h' : 'weekly'}`,
    group,
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  }
}

function base(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 10_000,
    error: null,
    status: 'ok'
  }
}

it('drops expired 5h while keeping current weekly unmutated, and returns the same reference when unchanged', () => {
  const limits: ProviderRateLimits = {
    ...base('antigravity'),
    session: win(100, 300, NOW),
    weekly: win(35, 10_080, FUTURE),
    buckets: [
      bucket('gemini-5h', 'Gemini Models', 100, 300, NOW),
      bucket('gemini-weekly', 'Gemini Models', 35, 10_080, FUTURE),
      bucket('3p-5h', 'Claude and GPT models', 0, 300, null)
    ]
  }

  const projected = withoutResetWindows(limits, NOW)
  expect(projected).not.toBe(limits)
  expect(projected.session).toBeNull()
  expect(projected.weekly?.usedPercent).toBe(35)
  expect(projected.buckets?.map((b) => b.id)).toEqual(['gemini-weekly', '3p-5h'])
  // Original cached reading stays untouched.
  expect(limits.session?.usedPercent).toBe(100)
  expect(limits.buckets?.map((b) => b.id)).toEqual(['gemini-5h', 'gemini-weekly', '3p-5h'])

  // Nothing expired on the projected reading -> exact same reference.
  expect(withoutResetWindows(projected, NOW)).toBe(projected)
})

it('clears Antigravity buckets when every primary Gemini bucket expires so 3p never promotes', () => {
  const limits: ProviderRateLimits = {
    ...base('antigravity'),
    session: win(100, 300, PAST),
    weekly: win(80, 10_080, PAST),
    buckets: [
      bucket('gemini-5h', 'Gemini Models', 100, 300, PAST),
      bucket('gemini-weekly', 'Gemini Models', 80, 10_080, PAST),
      bucket('3p-5h', 'Claude and GPT models', 0, 300, null),
      bucket('3p-weekly', 'Claude and GPT models', 0, 10_080, null)
    ]
  }

  const projected = withoutResetWindows(limits, NOW)
  expect(projected.buckets).toEqual([])
  expect(projected.session).toBeNull()
  expect(projected.weekly).toBeNull()

  // Single-pool 3p-only account still keeps its live 3p windows.
  const thirdPartyOnly: ProviderRateLimits = {
    ...base('antigravity'),
    session: win(100, 300, PAST),
    weekly: win(40, 10_080, FUTURE),
    buckets: [
      bucket('3p-5h', 'Claude and GPT models', 100, 300, PAST),
      bucket('3p-weekly', 'Claude and GPT models', 40, 10_080, FUTURE)
    ]
  }
  expect(withoutResetWindows(thirdPartyOnly, NOW).buckets?.map((b) => b.id)).toEqual(['3p-weekly'])
})

it('treats non-finite resetsAt as unknown and prunes Claude/Codex windows uniformly', () => {
  const limits: ProviderRateLimits = {
    ...base('claude'),
    session: win(100, 300, PAST),
    weekly: win(42, 10_080, Number.NaN),
    fableWeekly: win(90, 10_080, PAST),
    monthly: win(20, 43_200, Number.POSITIVE_INFINITY)
  }

  const projected = withoutResetWindows(limits, NOW)
  expect(projected.session).toBeNull()
  expect(projected.weekly?.usedPercent).toBe(42)
  expect(projected.fableWeekly).toBeNull()
  expect(projected.monthly?.usedPercent).toBe(20)
})

it('keeps both current 100% windows and preserves 5h-before-weekly order', () => {
  const limits: ProviderRateLimits = {
    ...base('antigravity'),
    session: win(100, 300, FUTURE),
    weekly: win(100, 10_080, FUTURE + 86_400_000),
    buckets: [
      bucket('gemini-weekly', 'Gemini Models', 100, 10_080, FUTURE + 86_400_000),
      bucket('gemini-5h', 'Gemini Models', 100, 300, FUTURE)
    ]
  }

  const projected = withoutResetWindows(limits, NOW)
  expect(projected).toBe(limits)
  const sections = getUsageWindowSections(projected)
  expect(sections.map((section) => section.window?.windowMinutes)).toEqual([300, 10_080])
})
