import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits, RateLimitBucket } from '../rate-limits/rate-limit-types'
import { getLastResetWindow } from './last-reset-window'

const NOW = 1_800_000_000_000
const MINUTE = 60_000

const bucket = (id: string, group: string, resetsAt: number): RateLimitBucket => ({
  id,
  name: id,
  group,
  usedPercent: 100,
  windowMinutes: 300,
  resetsAt,
  resetDescription: null
})

const reading = (extra: Partial<ProviderRateLimits>): ProviderRateLimits => ({
  provider: 'antigravity',
  session: null,
  weekly: null,
  updatedAt: NOW - 8 * MINUTE,
  error: null,
  status: 'ok',
  ...extra
})

describe('getLastResetWindow', () => {
  it('names the latest reset of the Gemini pool, never the Claude/GPT pool beside it', () => {
    const early = bucket('gemini-5h', 'Gemini Models', NOW - 9 * MINUTE)
    const late = bucket('gemini-weekly', 'Gemini Models', NOW)
    const live = bucket('gemini-next', 'Gemini Models', NOW + 1)
    const other = bucket('3p-5h', 'Claude and GPT models', NOW)

    expect(getLastResetWindow(reading({ buckets: [other, early, late, live] }), NOW)).toBe(late)
    expect(getLastResetWindow(reading({ buckets: [early, other] }), NOW)).toBe(early)
    expect(getLastResetWindow(reading({ buckets: [other] }), NOW)).toBe(other)
  })

  it('leaves failures, balances and limits that have not reset to their own words', () => {
    const past = [bucket('gemini-5h', 'Gemini Models', NOW)]

    expect(getLastResetWindow(reading({ buckets: past, status: 'fetching' }), NOW)).toBe(past[0])
    expect(getLastResetWindow(reading({ buckets: past, status: 'error' }), NOW)).toBeNull()
    expect(
      getLastResetWindow(
        reading({ buckets: past, prepaidBalance: { available: true, entries: [] } }),
        NOW
      )
    ).toBeNull()
    expect(getLastResetWindow(reading({ buckets: past }), NOW - 1)).toBeNull()
  })
})
