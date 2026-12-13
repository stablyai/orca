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
        resetMs !== prevResetMs
      if (storedReset || used < prevUsed - RESET_DROP_POINTS) {
        const boundaryMs = storedReset ? prevResetMs : tMs
        out.push([boundaryMs, prevUsed], [boundaryMs, 0])
      }
    }
    out.push([tMs, used])
  }
  return out
}

export function interpolateUsedAt(points: readonly [number, number][], tMs: number): number {
  if (points.length === 0) {
    return 0
  }
  if (tMs <= points[0][0]) {
    return points[0][1]
  }
  const last = points.at(-1)
  if (!last || tMs >= last[0]) {
    return last ? last[1] : 0
  }
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]
    const next = points[i]
    if (tMs <= next[0]) {
      const span = Math.max(1, next[0] - prev[0])
      const ratio = (tMs - prev[0]) / span
      return prev[1] + (next[1] - prev[1]) * ratio
    }
  }
  return last[1]
}

export function computeBucketBurn(
  points: readonly [number, number][],
  fromMs: number,
  toMs: number
): number {
  if (points.length === 0 || toMs <= fromMs) {
    return 0
  }
  // Why >= from: a reset exactly on the bucket start belongs to this bucket, not the one before.
  // Why: the bucket ending at the newest reading must see a reset that lands on that reading.
  const lastMs = points.at(-1)?.[0] ?? toMs
  const interior = points.filter(
    ([t]) => t >= fromMs && (t < toMs || (t === toMs && toMs >= lastMs))
  )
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
