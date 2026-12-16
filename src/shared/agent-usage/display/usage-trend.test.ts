import { describe, expect, it } from 'vitest'
import { buildUsageReadingSeriesKey } from '../rate-limits/usage-readings-types'
import { buildUsageWindowTrend } from './usage-trend'
import { computeUsageNextRefill } from './usage-details-view'
import { computeBucketBurn, expandResets, interpolateUsedAt } from './usage-trend-interpolation'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const NOW_MS = Date.UTC(2026, 4, 15, 16, 0, 0)

describe('buildUsageWindowTrend', () => {
  it('marks day one and unrecorded pace buckets when history just started', () => {
    const resetsAt = NOW_MS + 3 * DAY_MS
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'remaining',
      nowMs: NOW_MS,
      accounts: [
        {
          id: 'acct-1',
          label: 'ben@example.test',
          usedPercent: 60,
          resetsAt,
          updatedAt: NOW_MS,
          stale: false
        }
      ],
      readings: { version: 1, series: {} }
    })

    expect(trend.isDayOne).toBe(true)
    expect(trend.recordedSinceMs).toBeNull()
    expect(trend.samples).toHaveLength(1)
    expect(trend.samples.at(-1)?.pooled).toBe(40)
    expect(trend.paceBuckets).toHaveLength(7)
    expect(trend.paceBuckets.every((b) => !b.recorded)).toBe(true)
    expect(trend.nextRefill).toBeNull()
  })

  it('computes pooled trend, per-bucket pace burns, and staggered next refill across multiple accounts', () => {
    const resetA = NOW_MS + 2 * DAY_MS
    const resetB = NOW_MS + 3 * DAY_MS
    const startMs = resetA - 7 * DAY_MS
    const keyA = buildUsageReadingSeriesKey('local', 'codex', 'acct-a', 'weekly')
    const keyB = buildUsageReadingSeriesKey('local', 'codex', 'acct-b', 'weekly')

    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'used',
      nowMs: NOW_MS,
      accounts: [
        {
          id: 'acct-a',
          label: 'ben@example.test',
          usedPercent: 80,
          resetsAt: resetA,
          updatedAt: NOW_MS,
          stale: false
        },
        {
          id: 'acct-b',
          label: 'ada@example.test',
          usedPercent: 60,
          resetsAt: resetB,
          updatedAt: NOW_MS,
          stale: false
        }
      ],
      readings: {
        version: 1,
        series: {
          [keyA]: {
            windowMinutes: 10_080,
            points: [
              [Math.floor((startMs + HOUR_MS) / 1000), 10, Math.floor(resetA / 1000)],
              [Math.floor((startMs + 2 * DAY_MS) / 1000), 40, Math.floor(resetA / 1000)],
              [Math.floor((NOW_MS - 2 * HOUR_MS) / 1000), 75, Math.floor(resetA / 1000)]
            ]
          },
          [keyB]: {
            windowMinutes: 10_080,
            points: [
              [Math.floor((startMs + HOUR_MS) / 1000), 5, Math.floor(resetB / 1000)],
              [Math.floor((startMs + 2 * DAY_MS) / 1000), 20, Math.floor(resetB / 1000)],
              [Math.floor((NOW_MS - 2 * HOUR_MS) / 1000), 38, Math.floor(resetB / 1000)]
            ]
          }
        }
      }
    })

    // Readings start 5 days ago, inside the 7-day range.
    expect(trend.isDayOne).toBe(true)
    expect(trend.samples.at(-1)?.pooled).toBe(70)
    expect(trend.paceBuckets.some((b) => b.recorded && b.pooledBurn > 0)).toBe(true)
    expect(trend.evenPacePerBucket).toBeCloseTo(14.3, 1)
    // Earliest resetting account is acct-a (80% used across 2 accounts -> +40% pooled refill).
    expect(trend.nextRefill).toEqual({ inMs: 2 * DAY_MS, gainPercent: 40 })
  })

  it('accumulates burn across a mid-bucket account reset instead of dropping to zero', () => {
    const resetMs = NOW_MS + 3 * DAY_MS
    const startMs = NOW_MS - 7 * DAY_MS
    const key = buildUsageReadingSeriesKey('local', 'codex', 'acct-reset', 'weekly')
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'used',
      nowMs: NOW_MS,
      accounts: [
        {
          id: 'acct-reset',
          label: 'ben@example.test',
          usedPercent: 25,
          resetsAt: resetMs,
          updatedAt: NOW_MS,
          stale: false
        }
      ],
      readings: {
        version: 1,
        series: {
          [key]: {
            windowMinutes: 10_080,
            points: [
              [Math.floor((startMs + HOUR_MS) / 1000), 80, null],
              [Math.floor((startMs + 6 * HOUR_MS) / 1000), 95, null],
              [Math.floor((startMs + 12 * HOUR_MS) / 1000), 25, null]
            ]
          }
        }
      }
    })

    // First day bucket saw 80 -> 95 (+15) then reset -> 25 (+25) = 40% total burn.
    expect(trend.paceBuckets[0]?.pooledBurn).toBe(40)
  })

  it("plots the last 7 days for every window, with each account's own readings and resets", () => {
    const resetMs = NOW_MS - 3 * DAY_MS
    const toPoints = (points: [number, number, number][]): [number, number, number][] =>
      points.map(([t, used, r]) => [Math.floor(t / 1000), used, Math.floor(r / 1000)])
    const build = (windowMinutes: number, readingWindowKey: string) =>
      buildUsageWindowTrend({
        hostId: 'local',
        provider: 'codex',
        readingWindowKey,
        windowMinutes,
        display: 'used',
        nowMs: NOW_MS,
        accounts: [
          {
            id: 'old',
            label: 'old@example.test',
            usedPercent: 20,
            resetsAt: NOW_MS + 4 * DAY_MS,
            updatedAt: NOW_MS,
            stale: false
          },
          {
            id: 'new',
            label: 'new@example.test',
            usedPercent: 5,
            resetsAt: NOW_MS + DAY_MS,
            updatedAt: NOW_MS,
            stale: false
          }
        ],
        readings: {
          version: 1,
          series: {
            [buildUsageReadingSeriesKey('local', 'codex', 'old', readingWindowKey)]: {
              windowMinutes,
              points: toPoints([
                [NOW_MS - 9 * DAY_MS, 10, resetMs],
                [NOW_MS - 4 * DAY_MS, 70, resetMs],
                [NOW_MS - 2 * DAY_MS, 10, NOW_MS + 4 * DAY_MS]
              ])
            },
            [buildUsageReadingSeriesKey('local', 'codex', 'new', readingWindowKey)]: {
              windowMinutes,
              points: toPoints([[NOW_MS - DAY_MS, 2, NOW_MS + DAY_MS]])
            }
          }
        }
      })

    const weekly = build(10_080, 'weekly')
    const session = build(300, 'session')
    for (const trend of [weekly, session]) {
      expect(trend.startMs).toBe(NOW_MS - 7 * DAY_MS)
      expect(trend.endMs).toBe(NOW_MS)
      expect(trend.samples[0]?.tMs).toBe(trend.startMs)
      expect(trend.samples.at(-1)?.tMs).toBe(NOW_MS)
    }
    // The old account starts at the left edge from its reading before the range and drops at its reset.
    expect(weekly.resets).toEqual([
      { accountId: 'old', label: 'old@example.test', tMs: resetMs, value: 70 }
    ])
    const valueAt = (tMs: number, id: string) =>
      weekly.samples.find((s) => s.tMs === tMs)?.perAccount.find((a) => a.id === id)?.value
    expect(valueAt(resetMs - 1, 'old')).toBe(70)
    expect(valueAt(resetMs, 'old')).toBe(0)
    // The new account's line starts at its first reading.
    expect(valueAt(resetMs, 'new')).toBeUndefined()
    expect(valueAt(NOW_MS - DAY_MS, 'new')).toBe(2)
    // Pooled starts only once both accounts have a reading, carrying the old account's 10% forward.
    const pooledAt = (tMs: number) => weekly.samples.find((s) => s.tMs === tMs)?.pooled
    expect(pooledAt(resetMs)).toBeNull()
    expect(pooledAt(NOW_MS - DAY_MS)).toBe(6)
    // Pace keeps its own buckets: 7 days for a weekly window, the current 5h window otherwise.
    expect(weekly.paceBuckets[0]?.startMs).toBe(NOW_MS - 7 * DAY_MS)
    expect(weekly.paceBuckets.at(-1)?.endMs).toBe(NOW_MS)
    expect(session.paceBuckets).toHaveLength(5)
  })

  it('gives back the usage of every account that resets at the same moment', () => {
    const resetsAt = NOW_MS + 2 * HOUR_MS
    const account = (id: string, usedPercent: number, reset: number) => ({
      id,
      label: `${id}@example.test`,
      usedPercent,
      resetsAt: reset,
      updatedAt: NOW_MS,
      stale: false
    })
    const refill = computeUsageNextRefill(
      [account('a', 80, resetsAt), account('b', 60, resetsAt), account('c', 10, resetsAt + DAY_MS)],
      NOW_MS
    )
    expect(refill).toEqual({ inMs: 2 * HOUR_MS, gainPercent: 47 })
  })

  const oneAccountTrend = (points: [number, number, number | null][], liveUsed: number) => {
    const resetMs = NOW_MS + 3 * DAY_MS
    return buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'weekly',
      windowMinutes: 10_080,
      display: 'used',
      nowMs: NOW_MS,
      accounts: [
        {
          id: 'acct',
          label: 'ben@example.test',
          usedPercent: liveUsed,
          resetsAt: resetMs,
          updatedAt: NOW_MS,
          stale: false
        }
      ],
      readings: {
        version: 1,
        series: {
          [buildUsageReadingSeriesKey('local', 'codex', 'acct', 'weekly')]: {
            windowMinutes: 10_080,
            points: points.map(([tMs, used, r]) => [
              Math.floor(tMs / 1000),
              used,
              r === null ? null : Math.floor(r / 1000)
            ])
          }
        }
      }
    })
  }

  it('counts a stored reset as usage even when the usage barely drops', () => {
    const startMs = NOW_MS - 7 * DAY_MS
    const firstReset = startMs + 3 * HOUR_MS
    const trend = oneAccountTrend(
      [
        [startMs + HOUR_MS, 40, firstReset],
        [startMs + 5 * HOUR_MS, 35, NOW_MS + 3 * DAY_MS]
      ],
      35
    )
    // 40% before the reset, then 35% used since it: the reset gives 35% of new usage.
    expect(trend.paceBuckets[0]?.pooledBurn).toBe(35)
  })

  it('keeps the old usage until the reading that shows a reset with no stored reset time', () => {
    const startMs = NOW_MS - 7 * DAY_MS
    const trend = oneAccountTrend(
      [
        [startMs + HOUR_MS, 95, null],
        [startMs + 2.5 * DAY_MS, 25, null]
      ],
      25
    )
    expect(trend.paceBuckets[0]?.pooledBurn).toBe(0)
    expect(trend.paceBuckets[2]?.pooledBurn).toBe(25)
  })

  it('counts a reset that the live reading at now is the first to show', () => {
    const trend = oneAccountTrend([[NOW_MS - 2 * HOUR_MS, 60, null]], 10)
    // The bucket ending at now holds the drop to 10%: the 10% used since the reset counts.
    expect(trend.paceBuckets[6]?.endMs).toBe(NOW_MS)
    expect(trend.paceBuckets[6]?.pooledBurn).toBe(10)
  })

  it('ignores a stored reset time that had already passed when it was read', () => {
    const startMs = NOW_MS - 7 * DAY_MS
    const staleReset = startMs
    const trend = oneAccountTrend(
      [
        [startMs + HOUR_MS, 40, staleReset],
        [startMs + 5 * HOUR_MS, 45, staleReset]
      ],
      45
    )
    expect(trend.paceBuckets[0]?.pooledBurn).toBe(5)
  })

  it('treats a stored reset time that moves by seconds as the same window', () => {
    const points = expandResets([
      [NOW_MS - 10 * 60_000, 60, NOW_MS - 2_000],
      [NOW_MS, 61, NOW_MS + 3_000]
    ])
    expect(computeBucketBurn(points, NOW_MS - HOUR_MS, NOW_MS)).toBe(1)
  })

  it('shows the saved post-reset reading at the reset timestamp', () => {
    const points = expandResets([
      [NOW_MS - HOUR_MS, 95, null],
      [NOW_MS, 25, null],
      [NOW_MS + HOUR_MS, 30, null]
    ])
    expect(interpolateUsedAt(points, NOW_MS)).toBe(25)
  })

  it('keeps a finished bucket burn when a later reading arrives', () => {
    const before = expandResets([
      [NOW_MS - 2 * HOUR_MS, 60, null],
      [NOW_MS, 10, null]
    ])
    const after = expandResets([
      [NOW_MS - 2 * HOUR_MS, 60, null],
      [NOW_MS, 10, null],
      [NOW_MS + HOUR_MS, 10, null]
    ])
    expect(computeBucketBurn(before, NOW_MS - DAY_MS, NOW_MS)).toBe(10)
    expect(computeBucketBurn(after, NOW_MS - DAY_MS, NOW_MS)).toBe(10)
    expect(computeBucketBurn(after, NOW_MS, NOW_MS + DAY_MS)).toBe(0)
  })
})
