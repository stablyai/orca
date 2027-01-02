import { describe, expect, it } from 'vitest'
import {
  computeAccountWindowPool,
  isReadingStale,
  STALE_READING_THRESHOLD_MS,
  type AccountPoolMember
} from './weekly-account-pool'

const NOW = new Date(2026, 11, 7, 13, 30).getTime()
const MIN = 60_000

describe('computeAccountWindowPool', () => {
  it('returns null for empty members', () => {
    expect(computeAccountWindowPool([], 'remaining', NOW)).toBeNull()
  })

  it('produces contiguous segments from 0 deg whose sweeps sum to the pooled percent in both modes', () => {
    const members: AccountPoolMember[] = [
      {
        id: 'ben',
        usedPercent: 79,
        windowMinutes: 10_080,
        resetsAt: NOW + 3480 * MIN,
        updatedAt: NOW - 2 * MIN
      },
      {
        id: 'ada',
        usedPercent: 42,
        windowMinutes: 10_080,
        resetsAt: NOW + 3640 * MIN,
        updatedAt: NOW - 2 * MIN
      },
      {
        id: 'cy',
        usedPercent: 70,
        windowMinutes: 10_080,
        resetsAt: NOW + 3479 * MIN,
        updatedAt: NOW - 2 * MIN
      },
      {
        id: 'dee',
        usedPercent: 88,
        windowMinutes: 10_080,
        resetsAt: NOW + 3481 * MIN,
        updatedAt: NOW - 190 * MIN
      }
    ]

    for (const display of ['remaining', 'used'] as const) {
      const pool = computeAccountWindowPool(members, display, NOW)!
      expect(pool.count).toBe(4)
      expect(pool.pooledUsedPercent).toBeCloseTo((79 + 42 + 70 + 88) / 4, 5)
      expect(pool.pooledRemainingPercent).toBeCloseTo(100 - pool.pooledUsedPercent, 5)
      expect(pool.segments.map((s) => s.id)).toEqual(['ben', 'ada', 'cy', 'dee'])
      expect(pool.segments[0].startDeg).toBe(0)
      for (let i = 1; i < pool.segments.length; i += 1) {
        expect(pool.segments[i].startDeg).toBeCloseTo(pool.segments[i - 1].endDeg, 5)
      }
      const lastEnd = pool.segments.at(-1)!.endDeg
      expect(lastEnd).toBeCloseTo((360 * pool.displayedPercent) / 100, 5)
      expect(pool.segments[3].stale).toBe(true)
      expect(pool.segments[0].stale).toBe(false)
      expect(pool.oldestUpdatedAt).toBe(NOW - 190 * MIN)
      expect(pool.soonestResetAt).toBe(NOW + 3479 * MIN)
    }
  })

  it('prefers pending resets over passed resets when computing soonestResetAt', () => {
    const members: AccountPoolMember[] = [
      {
        id: 'a',
        usedPercent: 50,
        windowMinutes: 300,
        resetsAt: NOW - 10 * MIN,
        updatedAt: NOW - MIN
      },
      {
        id: 'b',
        usedPercent: 50,
        windowMinutes: 300,
        resetsAt: NOW + 90 * MIN,
        updatedAt: NOW - MIN
      }
    ]
    const pool = computeAccountWindowPool(members, 'remaining', NOW)!
    expect(pool.soonestResetAt).toBe(NOW + 90 * MIN)
  })

  it('marks readings older than 30 minutes as stale', () => {
    expect(isReadingStale(NOW - STALE_READING_THRESHOLD_MS, NOW)).toBe(false)
    expect(isReadingStale(NOW - STALE_READING_THRESHOLD_MS - 1, NOW)).toBe(true)
    expect(isReadingStale(0, NOW)).toBe(false)
  })

  it('skips non-finite usedPercent members instead of inflating remaining capacity', () => {
    const members: AccountPoolMember[] = [
      {
        id: 'bad',
        usedPercent: Number.NaN,
        windowMinutes: 300,
        resetsAt: NOW + 60 * MIN,
        updatedAt: NOW - MIN
      },
      {
        id: 'good',
        usedPercent: 80,
        windowMinutes: 300,
        resetsAt: NOW + 60 * MIN,
        updatedAt: NOW - MIN
      }
    ]
    const pool = computeAccountWindowPool(members, 'remaining', NOW)!
    expect(pool.count).toBe(1)
    expect(pool.pooledUsedPercent).toBe(80)
    expect(computeAccountWindowPool([members[0]], 'remaining', NOW)).toBeNull()
  })

  it('reports no elapsed share when a pooled account has no reset time', () => {
    const pool = computeAccountWindowPool(
      [
        { id: 'a', usedPercent: 80, windowMinutes: 300, resetsAt: null, updatedAt: NOW },
        { id: 'b', usedPercent: 20, windowMinutes: 300, resetsAt: NOW + 240 * MIN, updatedAt: NOW }
      ],
      'used',
      NOW
    )
    expect(pool?.pooledUsedPercent).toBe(50)
    expect(pool?.meanElapsedShare).toBeNull()
  })
})
