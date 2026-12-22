import { isAntigravitySecondaryBucket } from '../rate-limits/antigravity-usage-buckets'
import { validResetAt } from '../rate-limits/rate-limit-reset-format'
import type {
  ExtraUsageBalance,
  RateLimitBucket,
  RateLimitWindow
} from '../rate-limits/rate-limit-types'
import {
  getUsageWindowSections,
  isSpendWithoutLimit,
  type ProviderUsageWindows
} from './usage-provider-windows'

type UsageReading = ProviderUsageWindows & {
  status: string
  buckets?: readonly RateLimitBucket[]
  extraUsage?: ExtraUsageBalance | null
}

/**
 * The window a surface names once every limit it would show has reset: the latest to reset, from
 * the provider's main limits when any did. Null when a failure or balance has its own words.
 */
export function getLastResetWindow(reading: UsageReading, now: number): RateLimitWindow | null {
  if (
    reading.status === 'error' ||
    reading.prepaidBalance ||
    isSpendWithoutLimit(reading.extraUsage)
  ) {
    return null
  }
  let last: { window: RateLimitWindow; resetAt: number; scoped: boolean } | null = null
  for (const { kind, window } of getUsageWindowSections(reading)) {
    const resetAt = validResetAt(window?.resetsAt)
    if (!window || resetAt === null || resetAt > now) {
      continue
    }
    const scoped =
      kind === 'fableWeekly' ||
      kind === 'mcp' ||
      (reading.provider === 'antigravity' && isAntigravitySecondaryBucket(reading.buckets, window))
    if (!last || (last.scoped === scoped ? resetAt > last.resetAt : last.scoped)) {
      last = { window, resetAt, scoped }
    }
  }
  return last?.window ?? null
}
