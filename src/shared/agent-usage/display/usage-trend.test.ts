import { describe, expect, it } from 'vitest'
import { buildUsageReadingSeriesKey } from '../rate-limits/usage-readings-types'
import { buildUsageWindowTrend } from './usage-trend'
import { computeUsageNextRefill } from './usage-details-view'
import { computeBucketBurn, expandResets, interpolateUsedAt } from './usage-trend-interpolation'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const NOW_MS = Date.UTC(2026, 4, 15, 16, 0, 0)

describe('buildUsageWindowTrend', () => {
  it('computes day-one dotted origin and unrecorded pace buckets when history just started', () => {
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
    expect(trend.dottedOrigin?.pooled).toBe(100)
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

    expect(trend.isDayOne).toBe(false)
    expect(trend.dottedOrigin).toBeNull()
    expect(trend.samples.at(-1)?.pooled).toBe(70)
    expect(trend.projection.length).toBeGreaterThan(0)
    expect(trend.paceBuckets.some((b) => b.recorded && b.pooledBurn > 0)).toBe(true)
    expect(trend.evenPacePerBucket).toBeCloseTo(14.3, 1)
    // Earliest resetting account is acct-a (80% used across 2 accounts -> +40% pooled refill).
    expect(trend.nextRefill).toEqual({ inMs: 2 * DAY_MS, gainPercent: 40 })
    // Projection reaches 100% used at runOutAtMs before the window reset (matching RunOutCaption).
    expect(trend.runOutAtMs).not.toBeNull()
    expect(trend.runOutAtMs!).toBeLessThan(trend.endMs)
    expect(trend.projection.at(-1)?.tMs).toBe(trend.runOutAtMs)
    expect(trend.projection.at(-1)?.pooled).toBe(100)
  })

  it('accumulates burn across a mid-bucket account reset instead of dropping to zero', () => {
    const resetMs = NOW_MS + 3 * DAY_MS
    const startMs = resetMs - 7 * DAY_MS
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

  it('ends the window at the soonest reset and keeps the pace line and projection on the caption rate', () => {
    const account = (id: string, usedPercent: number, resetInMin: number) => ({
      id,
      label: id,
      usedPercent,
      resetsAt: NOW_MS + resetInMin * 60_000,
      updatedAt: NOW_MS,
      stale: false
    })
    const build = (usedPercent: number) =>
      buildUsageWindowTrend({
        hostId: 'local',
        provider: 'codex',
        readingWindowKey: 'session',
        windowMinutes: 300,
        display: 'used',
        nowMs: NOW_MS,
        // Elapsed shares 0.8, 0.5 and 0.2 average 0.5; the soonest reset is 60m out.
        accounts: [
          account('a1', usedPercent, 60),
          account('a2', usedPercent, 150),
          account('a3', usedPercent, 240)
        ],
        readings: null
      })

    const lasts = build(40)
    expect(lasts.endMs).toBe(NOW_MS + lasts.nextRefill!.inMs)
    expect(lasts.endMs - lasts.startMs).toBe(300 * 60_000)
    expect(lasts.samples.at(-1)?.evenPace).toBe(50)
    expect(lasts.runOutAtMs).toBeNull()
    // 40% over half a window is 8% per 30m, so 56% at the 60m reset.
    expect(lasts.projection.at(-1)).toMatchObject({ tMs: lasts.endMs, pooled: 56 })

    const outAfterReset = build(60)
    expect(outAfterReset.samples.at(-1)!.pooled).toBeGreaterThan(
      outAfterReset.samples.at(-1)!.evenPace
    )
    // 60% at 12% per 30m reaches 100% after 100m, past the 60m reset, so the line stops there.
    expect(outAfterReset.runOutAtMs).toBeNull()
    expect(outAfterReset.projection.at(-1)).toMatchObject({ tMs: outAfterReset.endMs, pooled: 84 })

    const outBeforeReset = build(90)
    expect(outBeforeReset.runOutAtMs).not.toBeNull()
    expect(outBeforeReset.runOutAtMs!).toBeLessThanOrEqual(outBeforeReset.endMs)
    expect(outBeforeReset.projection.at(-1)).toMatchObject({
      tMs: outBeforeReset.runOutAtMs,
      pooled: 100
    })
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
    const startMs = NOW_MS + 3 * DAY_MS - 7 * DAY_MS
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
    const startMs = NOW_MS + 3 * DAY_MS - 7 * DAY_MS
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

  it('derives the fallback elapsed share per account, as the pooled ring does', () => {
    const account = (id: string, usedPercent: number, resetInMin: number) => ({
      id,
      label: `${id}@example.test`,
      usedPercent,
      resetsAt: NOW_MS + resetInMin * 60_000,
      updatedAt: NOW_MS,
      stale: false
    })
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'session',
      windowMinutes: 300,
      display: 'used',
      nowMs: NOW_MS,
      accounts: [account('a', 30, 400), account('b', 40, 60)],
      readings: null
    })
    // Elapsed shares 0 and 0.8 average 0.4, so 35% used lasts until reset.
    expect(trend.runOutAtMs).toBeNull()
  })

  it('counts a reset that the live reading at now is the first to show', () => {
    const trend = oneAccountTrend([[NOW_MS - 2 * HOUR_MS, 60, null]], 10)
    // The bucket ending at now holds the drop to 10%: the 10% used since the reset counts.
    expect(trend.paceBuckets[3]?.endMs).toBe(NOW_MS)
    expect(trend.paceBuckets[3]?.pooledBurn).toBe(10)
  })

  it('ignores a stored reset time that had already passed when it was read', () => {
    const startMs = NOW_MS + 3 * DAY_MS - 7 * DAY_MS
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
