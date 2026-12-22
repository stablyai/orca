import { isAntigravityPrimaryBucket } from './antigravity-usage-buckets'
import { validResetAt } from './rate-limit-reset-format'
import type { RateLimitBucket } from './rate-limit-types'

type ResettableUsageWindow = {
  resetsAt: number | null
}

type ResettableUsageLimits = {
  session: ResettableUsageWindow | null
  weekly: ResettableUsageWindow | null
  fableWeekly?: ResettableUsageWindow | null
  monthly?: ResettableUsageWindow | null
  buckets?: readonly ResettableUsageWindow[]
}

type SummaryUsageLimits = ResettableUsageLimits & {
  provider: string
  buckets?: readonly (ResettableUsageWindow & Pick<RateLimitBucket, 'id' | 'group'>)[]
}

function isCurrentWindow(window: ResettableUsageWindow, now: number): boolean {
  const resetAt = validResetAt(window.resetsAt)
  return resetAt === null || resetAt > now
}

function currentWindow<W extends ResettableUsageWindow>(
  window: W | null | undefined,
  now: number
): W | null {
  return window && isCurrentWindow(window, now) ? window : null
}

// An elapsed window says nothing about usage since reset.
export function withoutResetWindows<T extends ResettableUsageLimits>(limits: T, now: number): T {
  const nextSession = currentWindow(limits.session, now)
  const nextWeekly = currentWindow(limits.weekly, now)
  const nextFableWeekly =
    limits.fableWeekly === undefined ? undefined : currentWindow(limits.fableWeekly, now)
  const nextMonthly = limits.monthly === undefined ? undefined : currentWindow(limits.monthly, now)

  const nextBuckets = limits.buckets?.some((bucket) => !isCurrentWindow(bucket, now))
    ? limits.buckets.filter((bucket) => isCurrentWindow(bucket, now))
    : limits.buckets

  if (
    nextSession === limits.session &&
    nextWeekly === limits.weekly &&
    nextFableWeekly === limits.fableWeekly &&
    nextMonthly === limits.monthly &&
    nextBuckets === limits.buckets
  ) {
    return limits
  }

  return {
    ...limits,
    session: nextSession,
    weekly: nextWeekly,
    ...(nextFableWeekly !== limits.fableWeekly ? { fableWeekly: nextFableWeekly } : {}),
    ...(nextMonthly !== limits.monthly ? { monthly: nextMonthly } : {}),
    ...(nextBuckets !== limits.buckets ? { buckets: nextBuckets } : {})
  }
}

/** For one-number summaries: once every Gemini window resets, the Claude/GPT pool must not take its place. */
export function usageSummaryWithoutResetWindows<T extends SummaryUsageLimits>(
  limits: T,
  now: number
): T {
  const current = withoutResetWindows(limits, now)
  const lostPrimaryPool =
    limits.provider === 'antigravity' &&
    current.buckets !== limits.buckets &&
    limits.buckets?.some(isAntigravityPrimaryBucket) &&
    !current.buckets?.some(isAntigravityPrimaryBucket)
  return lostPrimaryPool ? { ...current, session: null, weekly: null, buckets: [] } : current
}

/** Every reset withoutResetWindows acts on, so a clock can wake when one passes. */
export function usageResetTimes(limits: ResettableUsageLimits): (number | null | undefined)[] {
  return [
    limits.session,
    limits.weekly,
    limits.fableWeekly,
    limits.monthly,
    ...(limits.buckets ?? [])
  ].map((window) => window?.resetsAt)
}
