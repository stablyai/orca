import { isAntigravityPrimaryBucket } from './antigravity-usage-buckets'
import { validResetAt } from './rate-limit-reset-format'

export type ResettableUsageWindow = {
  resetsAt: number | null
}

export type ResettableUsageBucket = ResettableUsageWindow & {
  id?: unknown
  group?: unknown
}

export type ResettableUsageLimits = {
  provider: string
  session: ResettableUsageWindow | null
  weekly: ResettableUsageWindow | null
  fableWeekly?: ResettableUsageWindow | null
  monthly?: ResettableUsageWindow | null
  buckets?: readonly ResettableUsageBucket[]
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

function isPrimaryAntigravityBucket(bucket: ResettableUsageBucket): boolean {
  return isAntigravityPrimaryBucket({
    id: typeof bucket.id === 'string' ? bucket.id : undefined,
    group: typeof bucket.group === 'string' ? bucket.group : undefined
  })
}

function projectWithoutResetWindows(
  limits: ResettableUsageLimits,
  now: number,
  summary: boolean
): ResettableUsageLimits {
  let nextSession = currentWindow(limits.session, now)
  let nextWeekly = currentWindow(limits.weekly, now)
  const nextFableWeekly =
    limits.fableWeekly === undefined ? undefined : currentWindow(limits.fableWeekly, now)
  const nextMonthly = limits.monthly === undefined ? undefined : currentWindow(limits.monthly, now)

  let nextBuckets = limits.buckets
  if (limits.buckets && limits.buckets.length > 0) {
    const checkAntigravitySummary = summary && limits.provider === 'antigravity'
    let hasExpiredBucket = false
    let hadPrimary = false
    let hasCurrentPrimary = false
    for (const bucket of limits.buckets) {
      const current = isCurrentWindow(bucket, now)
      if (!current) {
        hasExpiredBucket = true
      }
      if (checkAntigravitySummary && isPrimaryAntigravityBucket(bucket)) {
        hadPrimary = true
        if (current) {
          hasCurrentPrimary = true
        }
      } else if (!checkAntigravitySummary && hasExpiredBucket) {
        break
      }
    }
    if (checkAntigravitySummary && hadPrimary && !hasCurrentPrimary) {
      nextSession = null
      nextWeekly = null
      nextBuckets = []
    } else if (hasExpiredBucket) {
      nextBuckets = limits.buckets.filter((bucket) => isCurrentWindow(bucket, now))
    }
  }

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

// Why: a window past its reset no longer describes the account, and 0% would hide use on another device.
export function withoutResetWindows<T extends ResettableUsageLimits>(limits: T, now: number): T
export function withoutResetWindows(
  limits: ResettableUsageLimits,
  now: number
): ResettableUsageLimits {
  return projectWithoutResetWindows(limits, now, false)
}

// Summary copy suppresses Antigravity rollups and 3P buckets only when raw Gemini existed and none remains.
export function withoutResetWindowsForSummary<T extends ResettableUsageLimits>(
  limits: T,
  now: number
): T
export function withoutResetWindowsForSummary(
  limits: ResettableUsageLimits,
  now: number
): ResettableUsageLimits {
  return projectWithoutResetWindows(limits, now, true)
}
