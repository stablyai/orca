import type { ExtraUsageBalance, ProviderRateLimits, RateLimitWindow } from './rate-limit-types'
import { validResetAt } from './rate-limit-reset-format'

export function overageCarriesTurns(extra: ExtraUsageBalance | null | undefined): boolean {
  if (!extra?.enabled) {
    return false
  }
  if (extra.unit === 'credits') {
    return extra.unlimited || extra.balance > 0
  }
  return extra.spentPercent !== null ? extra.spentPercent < 100 : (extra.balance ?? 0) > 0
}

function accountWideTurnWindows(
  limits: ProviderRateLimits
): (RateLimitWindow | null | undefined)[] {
  // ZCode stores its monthly MCP quota in `monthly`, which does not gate model turns.
  return [limits.session, limits.weekly, limits.provider === 'zcode' ? null : limits.monthly]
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
  return spentLimitWindowsUntil(accountWideTurnWindows(limits), coveringAt)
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

// By reset time, or by length when either reset is unknown: an unstarted 5h can't outlast a spent week.
function lapsesBy(window: RateLimitWindow, spent: RateLimitWindow): boolean {
  const at = validResetAt(window.resetsAt)
  const until = validResetAt(spent.resetsAt)
  return at !== null && until !== null
    ? at <= until
    : window.windowMinutes > 0 && window.windowMinutes <= spent.windowMinutes
}

// Orders spent windows for naming the blocker: unknown resets last, then by length.
function compareFreesAt(a: RateLimitWindow, b: RateLimitWindow): number {
  const at = validResetAt(a.resetsAt) ?? Number.POSITIVE_INFINITY
  const bt = validResetAt(b.resetsAt) ?? Number.POSITIVE_INFINITY
  return at === bt ? a.windowMinutes - b.windowMinutes : at < bt ? -1 : 1
}

/** Each window with no usable room until a spent window in its scope frees up, mapped to that spent
 *  window. Scopes are the account-wide windows (not ZCode's MCP month) and each grouped pool. Fable
 *  is a per-model cap under the account limits, so it can be blocked but never blocks. Nothing is
 *  blocked while overage carries turns. */
export function getBlockedUsageWindows(
  limits: ProviderRateLimits
): ReadonlyMap<RateLimitWindow, RateLimitWindow> {
  const blocked = new Map<RateLimitWindow, RateLimitWindow>()
  if (overageCarriesTurns(limits.extraUsage)) {
    return blocked
  }
  const accountWide = [...accountWideTurnWindows(limits), limits.fableWeekly]
  const scopes = new Map<string, (RateLimitWindow | null | undefined)[]>([['', accountWide]])
  for (const bucket of limits.buckets ?? []) {
    if (bucket.group) {
      scopes.set(bucket.group, [...(scopes.get(bucket.group) ?? []), bucket])
    }
  }
  for (const scope of scopes.values()) {
    const windows = scope.filter((window): window is RateLimitWindow => window != null)
    // Latest-freeing first, so each blocked window names that one; a spent window with neither a
    // reset nor a length can't be placed.
    const spent = windows
      .filter(
        (window) =>
          window.usedPercent >= 100 &&
          window !== limits.fableWeekly &&
          (validResetAt(window.resetsAt) !== null || window.windowMinutes > 0)
      )
      .sort((a, b) => compareFreesAt(b, a))
    for (const window of windows) {
      const blocker = spent.find(
        (other) =>
          other !== window &&
          lapsesBy(window, other) &&
          // Two spent windows that lapse together: only the longer one stays undimmed.
          (window.usedPercent < 100 ||
            window === limits.fableWeekly ||
            !lapsesBy(other, window) ||
            window.windowMinutes < other.windowMinutes)
      )
      if (blocker) {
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
  return accountWideTurnWindows(limits).some(Boolean) && rateLimitSpentUntil(limits) === undefined
}
