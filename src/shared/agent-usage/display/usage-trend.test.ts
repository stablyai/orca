import { describe, expect, it } from 'vitest'
import { buildUsageReadingSeriesKey } from '../rate-limits/usage-readings-types'
import { buildUsageWindowTrend } from './usage-trend'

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
    const startMs = Math.round((resetA + resetB) / 2) - 7 * DAY_MS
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

  it('uses mean reset for endMs so skewed multi-account run-out projection is not clamped to median', () => {
    const MIN_MS = 60_000
    const trend = buildUsageWindowTrend({
      hostId: 'local',
      provider: 'codex',
      readingWindowKey: 'session',
      windowMinutes: 300,
      display: 'remaining',
      nowMs: NOW_MS,
      accounts: [
        {
          id: 'a1',
          label: 'a1',
          usedPercent: 80,
          resetsAt: NOW_MS + 10 * MIN_MS,
          updatedAt: NOW_MS,
          stale: false
        },
        {
          id: 'a2',
          label: 'a2',
          usedPercent: 80,
          resetsAt: NOW_MS + 10 * MIN_MS,
          updatedAt: NOW_MS,
          stale: false
        },
        {
          id: 'a3',
          label: 'a3',
          usedPercent: 80,
          resetsAt: NOW_MS + 300 * MIN_MS,
          updatedAt: NOW_MS,
          stale: false
        }
      ],
      readings: { version: 1, series: {} }
    })

    // Mean reset is ~107m out; run-out is ~45m out (must not clamp to the 10m median).
    expect(trend.runOutAtMs).not.toBeNull()
    expect(trend.runOutAtMs! - NOW_MS).toBeGreaterThanOrEqual(40 * MIN_MS)
    expect(trend.runOutAtMs!).toBeLessThan(trend.endMs)
  })
})
