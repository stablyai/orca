import { describe, expect, it } from 'vitest'
import { formatRateLimitWindowChipLabel } from './rate-limit-window-label'

const NOW = 1_765_000_000_000
const HOUR = 60 * 60 * 1000

describe('formatRateLimitWindowChipLabel', () => {
  it('counts down to a known reset', () => {
    expect(
      formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt: NOW + 3.5 * HOUR }, NOW)
    ).toBe('3h 30m')
  })

  it('reads a passed reset, including epoch 0, as now', () => {
    expect(formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt: NOW - 1 }, NOW)).toBe(
      'now'
    )
    expect(formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt: 0 }, NOW)).toBe('now')
  })

  it.each([null, Number.NaN, Infinity, -Infinity, 8.64e15 + 1])(
    'falls back to the window length for reset %s',
    (resetsAt) => {
      expect(formatRateLimitWindowChipLabel({ windowMinutes: 300, resetsAt }, NOW)).toBe('5h')
      expect(formatRateLimitWindowChipLabel({ windowMinutes: 10080, resetsAt }, NOW)).toBe('wk')
    }
  )
})
