const MINUTE_MS = 60_000
const DAY_MINUTES = 24 * 60
const MIN_ELAPSED_FOR_ESTIMATE = 0.1
const MIN_USED_FOR_ESTIMATE = 1
const LIMIT_REACHED_REMAINING = 0.5
// Why: elapsed shares come from float math, so exact 10% or exactly-even usage must not flip.
const SHARE_EPSILON = 1e-9

export type UsageRunOutEstimate =
  | { kind: 'none' }
  | { kind: 'limit'; resetsAt: number | null }
  | { kind: 'early' }
  | { kind: 'lasts' }
  | { kind: 'out'; at: number }

export type UsageRunOutInput = {
  memberCount: number
  pooledUsedPercent: number
  windowMinutes: number
  meanElapsedShare: number | null
  soonestResetAt: number | null
  now: number
}

/** Average-rate run-out estimate for the current window using resetsAt + windowMinutes only. */
export function estimateWindowRunOut(input: UsageRunOutInput): UsageRunOutEstimate {
  if (
    !(input.memberCount > 0) ||
    !Number.isFinite(input.pooledUsedPercent) ||
    !Number.isFinite(input.now)
  ) {
    return { kind: 'none' }
  }
  const used = Math.max(0, Math.min(100, input.pooledUsedPercent))
  const left = 100 - used
  if (left <= LIMIT_REACHED_REMAINING) {
    return { kind: 'limit', resetsAt: input.soonestResetAt }
  }
  if (
    input.meanElapsedShare === null ||
    !Number.isFinite(input.meanElapsedShare) ||
    !Number.isFinite(input.windowMinutes) ||
    input.windowMinutes <= 0 ||
    input.meanElapsedShare < MIN_ELAPSED_FOR_ESTIMATE - SHARE_EPSILON ||
    used < MIN_USED_FOR_ESTIMATE
  ) {
    return { kind: 'early' }
  }

  const ratePerMin = used / (input.meanElapsedShare * input.windowMinutes)
  const outInMin = left / ratePerMin
  // Why: "runs out" must match the ring tick (used > time passed) exactly, without float drift.
  const meanResetMin = (1 - input.meanElapsedShare) * input.windowMinutes
  if (used <= (input.meanElapsedShare + SHARE_EPSILON) * 100) {
    return { kind: 'lasts' }
  }

  const stepMs = (outInMin > DAY_MINUTES ? 60 : 15) * MINUTE_MS
  const rawAt = input.now + outInMin * MINUTE_MS
  let at = Math.round(rawAt / stepMs) * stepMs
  if (at <= input.now) {
    at = Math.ceil(rawAt / stepMs) * stepMs
  }
  const resetAt = input.now + meanResetMin * MINUTE_MS
  if (at > resetAt) {
    at = rawAt
  }
  return { kind: 'out', at }
}
