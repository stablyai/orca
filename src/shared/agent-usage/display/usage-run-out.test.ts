import { describe, expect, it } from 'vitest'
import { estimateWindowRunOut } from './usage-run-out'
import { computeAccountWindowPool } from './weekly-account-pool'

const NOW = new Date(2026, 11, 7, 13, 30).getTime()
const MIN = 60_000

describe('estimateWindowRunOut', () => {
  it('returns none when there are no readings', () => {
    expect(
      estimateWindowRunOut({
        memberCount: 0,
        pooledUsedPercent: 0,
        windowMinutes: 10_080,
        meanElapsedShare: null,
        soonestResetAt: null,
        now: NOW
      })
    ).toEqual({ kind: 'none' })
  })

  it('returns limit when remaining is at or below 0.5%', () => {
    const resetsAt = NOW + 155 * MIN
    expect(
      estimateWindowRunOut({
        memberCount: 1,
        pooledUsedPercent: 100,
        windowMinutes: 300,
        meanElapsedShare: 0.48,
        soonestResetAt: resetsAt,
        now: NOW
      })
    ).toEqual({ kind: 'limit', resetsAt })
  })

  it('returns early under 10% elapsed or under 1% used', () => {
    expect(
      estimateWindowRunOut({
        memberCount: 1,
        pooledUsedPercent: 5,
        windowMinutes: 300,
        meanElapsedShare: 0.05,
        soonestResetAt: NOW + 285 * MIN,
        now: NOW
      })
    ).toEqual({ kind: 'early' })

    expect(
      estimateWindowRunOut({
        memberCount: 1,
        pooledUsedPercent: 0.5,
        windowMinutes: 10_080,
        meanElapsedShare: 0.5,
        soonestResetAt: NOW + 5040 * MIN,
        now: NOW
      })
    ).toEqual({ kind: 'early' })
  })

  it('returns lasts when pace is slower than even pace', () => {
    expect(
      estimateWindowRunOut({
        memberCount: 2,
        pooledUsedPercent: 22,
        windowMinutes: 10_080,
        meanElapsedShare: 0.3,
        soonestResetAt: NOW + 5430 * MIN,
        now: NOW
      })
    ).toEqual({ kind: 'lasts' })
  })

  it('estimates run-out time rounded to 60m over 24h and 15m under 24h', () => {
    const overDay = estimateWindowRunOut({
      memberCount: 4,
      pooledUsedPercent: 69.75,
      windowMinutes: 10_080,
      meanElapsedShare: 0.65,
      soonestResetAt: NOW + 3479 * MIN,
      now: NOW
    })
    expect(overDay.kind).toBe('out')
    if (overDay.kind === 'out') {
      expect(overDay.at % (60 * MIN)).toBe(0)
      expect(overDay.at).toBeGreaterThan(NOW)
      expect(overDay.at).toBeLessThan(NOW + 3520 * MIN)
    }

    const underDay = estimateWindowRunOut({
      memberCount: 1,
      pooledUsedPercent: 60,
      windowMinutes: 300,
      meanElapsedShare: 0.4,
      soonestResetAt: NOW + 180 * MIN,
      now: NOW
    })
    expect(underDay.kind).toBe('out')
    if (underDay.kind === 'out') {
      expect(underDay.at % (15 * MIN)).toBe(0)
      expect(underDay.at).toBeGreaterThan(NOW)
      expect(underDay.at).toBeLessThan(NOW + 180 * MIN)
    }
  })

  it('guards non-finite inputs and never rounds an imminent run-out into the past', () => {
    expect(
      estimateWindowRunOut({
        memberCount: 1,
        pooledUsedPercent: Number.NaN,
        windowMinutes: 300,
        meanElapsedShare: 0.5,
        soonestResetAt: NOW + 150 * MIN,
        now: NOW
      })
    ).toEqual({ kind: 'none' })

    const justPastQuarter = NOW + 2 * MIN
    const imminent = estimateWindowRunOut({
      memberCount: 1,
      pooledUsedPercent: 99,
      windowMinutes: 300,
      meanElapsedShare: 296 / 300,
      soonestResetAt: justPastQuarter + 4 * MIN,
      now: justPastQuarter
    })
    expect(imminent.kind).toBe('out')
    if (imminent.kind === 'out') {
      expect(imminent.at).toBeGreaterThan(justPastQuarter)
      expect(imminent.at).toBeLessThanOrEqual(justPastQuarter + 4 * MIN)
    }
  })

  it('says runs out only when pooled use is past the time passed, even with a reset beyond the window', () => {
    const estimateFor = (usedPercents: [number, number]) => {
      const pool = computeAccountWindowPool(
        [
          {
            id: 'a',
            usedPercent: usedPercents[0],
            windowMinutes: 300,
            resetsAt: NOW + 400 * MIN,
            updatedAt: NOW
          },
          {
            id: 'b',
            usedPercent: usedPercents[1],
            windowMinutes: 300,
            resetsAt: NOW + 60 * MIN,
            updatedAt: NOW
          }
        ],
        'used',
        NOW
      )!
      expect(pool.meanElapsedShare).toBeCloseTo(0.4)
      return estimateWindowRunOut({
        ...pool,
        memberCount: pool.count,
        windowMinutes: 300,
        now: NOW
      })
    }
    expect(estimateFor([30, 40]).kind).toBe('lasts')
    expect(estimateFor([40, 50]).kind).toBe('out')
  })

  it('says lasts at exactly even use', () => {
    expect(
      estimateWindowRunOut({
        memberCount: 1,
        pooledUsedPercent: 95,
        windowMinutes: 300,
        meanElapsedShare: 0.95,
        soonestResetAt: NOW + 15 * MIN,
        now: NOW
      }).kind
    ).toBe('lasts')
  })

  it('treats exactly even usage and exactly 10% elapsed as the boundary despite float drift', () => {
    const estimateFor = (usedPercent: number, minutesLeft: number) => {
      const pool = computeAccountWindowPool(
        [
          {
            id: 'a',
            usedPercent,
            windowMinutes: 300,
            resetsAt: NOW + minutesLeft * MIN,
            updatedAt: NOW
          }
        ],
        'used',
        NOW
      )!
      return estimateWindowRunOut({
        memberCount: pool.count,
        pooledUsedPercent: pool.pooledUsedPercent,
        windowMinutes: 300,
        meanElapsedShare: pool.meanElapsedShare,
        soonestResetAt: pool.soonestResetAt,
        now: NOW
      }).kind
    }
    // 60 of 300 minutes passed and 20% used is exactly on pace.
    expect(estimateFor(20, 240)).toBe('lasts')
    // 30 of 300 minutes passed is exactly the 10% needed for an estimate.
    expect(estimateFor(5, 270)).not.toBe('early')
  })
})
