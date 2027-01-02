import { hasUsageReadingResetChanged } from '../rate-limits/usage-readings-types'

// Without a stored reset time, only a drop this large reads as a window reset rather than noise.
const RESET_DROP_POINTS = 25

export type SeriesPoint = readonly [tMs: number, used: number, resetMs: number | null]

/**
 * Marks each window reset as a drop to 0: at the reading's stored reset time when it has one,
 * otherwise at the later reading, so post-reset usage never lands before the reset.
 */
export function expandResets(points: readonly SeriesPoint[]): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < points.length; i += 1) {
    const [tMs, used, resetMs] = points[i]
    const prev = points[i - 1]
    if (prev) {
      const [prevMs, prevUsed, prevResetMs] = prev
      // Why: a reset time already past when read, or repeated by the next reading, proves nothing.
      const storedReset =
        prevResetMs !== null &&
        prevResetMs > prevMs &&
        tMs >= prevResetMs &&
        hasUsageReadingResetChanged(prevResetMs / 1000, resetMs === null ? null : resetMs / 1000)
      if (storedReset || used < prevUsed - RESET_DROP_POINTS) {
        const boundaryMs = storedReset ? prevResetMs : tMs
        out.push([boundaryMs, prevUsed], [boundaryMs, 0])
      }
    }
    out.push([tMs, used])
  }
  return out
}

/** Each reset drop expandResets marked, as [tMs, used just before]. */
export function findResetDrops(points: readonly [number, number][]): [number, number][] {
  const drops: [number, number][] = []
  for (let i = 1; i < points.length; i += 1) {
    const [tMs, used] = points[i]
    const [prevMs, prevUsed] = points[i - 1]
    if (tMs === prevMs && used === 0 && prevUsed > 0) {
      drops.push([tMs, prevUsed])
    }
  }
  return drops
}

/** Usage at tMs; at a timestamp with several points (a reset), the last one, as the saved reading shows. */
export function interpolateUsedAt(points: readonly [number, number][], tMs: number): number {
  if (points.length === 0) {
    return 0
  }
  if (tMs < points[0][0]) {
    return points[0][1]
  }
  const last = points.at(-1)!
  if (tMs >= last[0]) {
    return last[1]
  }
  for (let i = 1; i < points.length; i += 1) {
    const next = points[i]
    if (next[0] > tMs) {
      const prev = points[i - 1]
      const span = Math.max(1, next[0] - prev[0])
      return prev[1] + (next[1] - prev[1]) * ((tMs - prev[0]) / span)
    }
  }
  return last[1]
}

/** The last reading at or before tMs, carried forward; at a reset, the post-reset value. */
export function lastUsedAt(points: readonly [number, number][], tMs: number): number {
  let used = points[0]?.[1] ?? 0
  for (const [t, u] of points) {
    if (t > tMs) {
      break
    }
    used = u
  }
  return used
}

export function computeBucketBurn(
  points: readonly [number, number][],
  fromMs: number,
  toMs: number
): number {
  if (points.length === 0 || toMs <= fromMs) {
    return 0
  }
  // Why: points exactly on a boundary belong to the bucket ending there, whatever comes later.
  const interior = points.filter(([t]) => t > fromMs && t <= toMs)
  const samples: number[] = [
    interpolateUsedAt(points, fromMs),
    ...interior.map(([, u]) => u),
    interpolateUsedAt(points, toMs)
  ]
  let burn = 0
  // Resets are explicit drops to 0, so only rises count as usage.
  for (let i = 1; i < samples.length; i += 1) {
    burn += Math.max(0, samples[i] - samples[i - 1])
  }
  return burn
}
