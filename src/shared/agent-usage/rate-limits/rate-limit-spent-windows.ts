import type { ExtraUsageBalance, ProviderRateLimits, RateLimitWindow } from './rate-limit-types'
import { validResetAt } from './rate-limit-reset-format'

function overageCarriesTurns(extra: ExtraUsageBalance | null | undefined): boolean {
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
    if (!window || window.usedPercent < 100) {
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

/** Each window with no usable room until a spent window in its scope resets, mapped to that spent
 *  window. Scopes are the account-wide windows (not Fable or ZCode's MCP month) and each grouped
 *  pool. Blocked: resets no later than the spent window, or by length when either reset is unknown.
 *  Nothing is blocked while overage carries turns. */
export function getBlockedUsageWindows(
  limits: ProviderRateLimits
): ReadonlyMap<RateLimitWindow, RateLimitWindow> {
  const blocked = new Map<RateLimitWindow, RateLimitWindow>()
  if (overageCarriesTurns(limits.extraUsage)) {
    return blocked
  }
  const accountWide = [
    limits.session,
    limits.weekly,
    limits.provider === 'zcode' ? null : limits.monthly
  ]
  const scopes = new Map<string, (RateLimitWindow | null | undefined)[]>([['', accountWide]])
  for (const bucket of limits.buckets ?? []) {
    if (bucket.group) {
      scopes.set(bucket.group, [...(scopes.get(bucket.group) ?? []), bucket])
    }
  }
  for (const scope of scopes.values()) {
    const windows = scope.filter((window): window is RateLimitWindow => window != null)
    const until = spentLimitWindowsUntil(windows, Number.POSITIVE_INFINITY)
    const setsUntil = (window: RateLimitWindow): boolean =>
      window.usedPercent >= 100 && validResetAt(window.resetsAt) === until
    const blocker = windows
      .filter(setsUntil)
      .reduce<RateLimitWindow | null>(
        (longest, window) =>
          longest && longest.windowMinutes >= window.windowMinutes ? longest : window,
        null
      )
    if (until === undefined || !blocker) {
      continue
    }
    for (const window of windows) {
      const at = validResetAt(window.resetsAt)
      const lapses =
        at !== null && until !== null
          ? at <= until
          : window.windowMinutes > 0 && window.windowMinutes <= blocker.windowMinutes
      if (lapses && !setsUntil(window)) {
        blocked.set(window, blocker)
      }
    }
  }
  return blocked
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
