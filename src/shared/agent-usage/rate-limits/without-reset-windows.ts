import { isAntigravityPrimaryBucket } from './antigravity-usage-buckets'
import { validResetAt } from './rate-limit-reset-format'
import type { RateLimitBucket, RateLimitWindow } from './rate-limit-types'

// Structural so mobile's decoded snapshot, whose provider id is any string, fits too.
type RateLimitWindowHolder = {
  provider: string
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  fableWeekly?: RateLimitWindow | null
  monthly?: RateLimitWindow | null
  buckets?: readonly (RateLimitWindow & Pick<RateLimitBucket, 'id' | 'group'>)[]
}

function isWindowCurrent(window: RateLimitWindow, now: number): boolean {
  const resetAt = validResetAt(window.resetsAt)
  return resetAt === null || resetAt > now
}

// Why: a window past its reset no longer describes the account, and 0% would hide use on another device.
export function withoutResetWindows<T extends RateLimitWindowHolder>(limits: T, now: number): T {
  const current = (window: RateLimitWindow | null | undefined): RateLimitWindow | null =>
    window && isWindowCurrent(window, now) ? window : null

  const session = current(limits.session)
  const weekly = current(limits.weekly)
  const fableWeekly = limits.fableWeekly ? current(limits.fableWeekly) : limits.fableWeekly
  const monthly = limits.monthly ? current(limits.monthly) : limits.monthly

  let buckets = limits.buckets
  let lostAntigravityPrimary = false
  if (limits.buckets) {
    const filtered = limits.buckets.filter((bucket) => isWindowCurrent(bucket, now))
    if (filtered.length !== limits.buckets.length) {
      // Never promote untouched 3P buckets into the primary headline once every Gemini bucket has reset.
      lostAntigravityPrimary =
        limits.provider === 'antigravity' &&
        limits.buckets.some(isAntigravityPrimaryBucket) &&
        !filtered.some(isAntigravityPrimaryBucket)
      buckets = lostAntigravityPrimary ? [] : filtered
    }
  }

  const nextSession = lostAntigravityPrimary ? null : session
  const nextWeekly = lostAntigravityPrimary ? null : weekly
  if (
    nextSession === limits.session &&
    nextWeekly === limits.weekly &&
    fableWeekly === limits.fableWeekly &&
    monthly === limits.monthly &&
    buckets === limits.buckets
  ) {
    return limits
  }

  return {
    ...limits,
    session: nextSession,
    weekly: nextWeekly,
    ...(limits.fableWeekly !== undefined ? { fableWeekly } : {}),
    ...(limits.monthly !== undefined ? { monthly } : {}),
    ...(limits.buckets !== undefined ? { buckets } : {})
  }
}

/** Every reset time withoutResetWindows acts on, so callers can wake at the next expiry. */
export function rateLimitResetTimes(limits: RateLimitWindowHolder): (number | null)[] {
  return [
    limits.session?.resetsAt ?? null,
    limits.weekly?.resetsAt ?? null,
    limits.fableWeekly?.resetsAt ?? null,
    limits.monthly?.resetsAt ?? null,
    ...(limits.buckets?.map((bucket) => bucket.resetsAt) ?? [])
  ]
}
