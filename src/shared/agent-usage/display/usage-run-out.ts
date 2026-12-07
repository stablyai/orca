const MINUTE_MS = 60_000
const DAY_MINUTES = 24 * 60
const MIN_ELAPSED_FOR_ESTIMATE = 0.1
const MIN_USED_FOR_ESTIMATE = 1
const LIMIT_REACHED_REMAINING = 0.5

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
  meanResetRemainingMs: number | null
  now: number
}

/** Average-rate run-out estimate for the current window using resetsAt + windowMinutes only. */
export function estimateWindowRunOut(input: UsageRunOutInput): UsageRunOutEstimate {
  if (input.memberCount <= 0) {
    return { kind: 'none' }
  }
  const used = Math.max(0, Math.min(100, input.pooledUsedPercent))
  const left = 100 - used
  if (left <= LIMIT_REACHED_REMAINING) {
    return { kind: 'limit', resetsAt: input.soonestResetAt }
  }
  if (
    input.meanElapsedShare === null ||
    input.windowMinutes <= 0 ||
    input.meanElapsedShare < MIN_ELAPSED_FOR_ESTIMATE ||
    used < MIN_USED_FOR_ESTIMATE
  ) {
    return { kind: 'early' }
  }

  const ratePerMin = used / (input.meanElapsedShare * input.windowMinutes)
  const outInMin = left / ratePerMin
  const meanResetMin =
    input.meanResetRemainingMs !== null
      ? input.meanResetRemainingMs / MINUTE_MS
      : (1 - input.meanElapsedShare) * input.windowMinutes
  if (outInMin >= meanResetMin) {
    return { kind: 'lasts' }
  }

  const stepMs = (outInMin > DAY_MINUTES ? 60 : 15) * MINUTE_MS
  const at = Math.round((input.now + outInMin * MINUTE_MS) / stepMs) * stepMs
  return { kind: 'out', at }
}
