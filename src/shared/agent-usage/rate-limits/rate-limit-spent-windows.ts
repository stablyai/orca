import type { ExtraUsageBalance, ProviderRateLimits, RateLimitWindow } from './rate-limit-types'

export function overageCarriesTurns(extra: ExtraUsageBalance | null | undefined): boolean {
  if (!extra?.enabled) {
    return false
  }
  if (extra.unit === 'credits') {
    return extra.unlimited || extra.balance > 0
  }
  return extra.spentPercent !== null ? extra.spentPercent < 100 : (extra.balance ?? 0) > 0
}

/** When the account's spent windows all reset: undefined when none blocks every model, null when
 *  one does but its reset is unknown. Model-only windows (Fable, buckets) never block all turns.
 *  With `coveringAt`, only a window known to have begun by then counts. */
export function rateLimitSpentUntil(
  limits: ProviderRateLimits,
  coveringAt = Number.POSITIVE_INFINITY
): number | null | undefined {
  if (overageCarriesTurns(limits.extraUsage)) {
    return undefined
  }
  return spentLimitWindowsUntil([limits.session, limits.weekly, limits.monthly], coveringAt)
}

export function spentLimitWindowsUntil(
  windows: readonly (RateLimitWindow | null | undefined)[],
  coveringAt: number,
  after = Number.NEGATIVE_INFINITY
): number | null | undefined {
  let until: number | null | undefined
  for (const window of windows) {
    // Rounded as the meter shows it: 99.5 already reads as full.
    if (!window || Math.round(window.usedPercent) < 100) {
      continue
    }
    if (window.resetsAt === null || !Number.isFinite(window.resetsAt)) {
      // Its start is unknown too, so it never shows it had begun by `coveringAt`.
      if (Number.isFinite(coveringAt)) {
        continue
      }
      return null
    }
    if (window.resetsAt <= after || window.resetsAt - window.windowMinutes * 60_000 > coveringAt) {
      continue
    }
    until = Math.max(until ?? window.resetsAt, window.resetsAt)
  }
  return until
}

/** Whether the reading affirmatively shows turns can run: an account-wide window with room, or
 *  overage that carries turns. A reading with neither shows nothing, not room. */
export function rateLimitShowsRoom(limits: ProviderRateLimits): boolean {
  if (overageCarriesTurns(limits.extraUsage)) {
    return true
  }
  const windows = [limits.session, limits.weekly, limits.monthly]
  return windows.some(Boolean) && rateLimitSpentUntil(limits) === undefined
}
