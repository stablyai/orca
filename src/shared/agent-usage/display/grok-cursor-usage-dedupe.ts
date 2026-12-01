import { CURSOR_MODELS_BUCKET_NAME } from '../rate-limits/cursor-usage-buckets'
import type { RateLimitBucket, RateLimitWindow } from '../rate-limits/rate-limit-types'

const RESET_TOLERANCE_MS = 3 * 60_000

export function sharedGrokWeekResetAt(
  week: RateLimitWindow | null | undefined,
  buckets: RateLimitBucket[] | undefined
): number | null {
  const models = buckets?.find((bucket) => bucket.name === CURSOR_MODELS_BUCKET_NAME)
  if (
    week?.resetsAt != null &&
    models?.resetsAt != null &&
    week.windowMinutes > 0 &&
    week.windowMinutes === models.windowMinutes &&
    Math.abs(week.resetsAt - models.resetsAt) <= RESET_TOLERANCE_MS
  ) {
    return Math.min(week.resetsAt, models.resetsAt)
  }
  return null
}

export function cursorPlanSharesGrokQuota(planType: unknown): boolean {
  const plan = typeof planType === 'string' ? planType.trim().toLowerCase() : ''
  return ['super', 'plus', 'premium'].includes(plan) || /^unified_.+/.test(plan)
}

type UsageReading = {
  provider: string
  status: string
  weekly: RateLimitWindow | null
  monthly?: RateLimitWindow | null
  buckets?: RateLimitBucket[]
  planType?: string | null
  usageMetadata?: { isUnifiedBillingUser?: boolean; sharedGrokPlan?: boolean }
}

/** Apply only to the visible usage roster from one host, after provider visibility settings. */
export function mergeGrokBuildUsage<T extends UsageReading>(providers: T[], now = Date.now()): T[] {
  const grok = providers.find((p) => p.provider === 'grok')
  const cursor = providers.find((p) => p.provider === 'cursor')
  const sharedReset = sharedGrokWeekResetAt(grok?.weekly, cursor?.buckets)
  if (
    grok?.status !== 'ok' ||
    grok.usageMetadata?.isUnifiedBillingUser !== true ||
    sharedReset === null ||
    sharedReset <= now ||
    cursor?.status !== 'ok' ||
    cursor.usageMetadata?.sharedGrokPlan !== true ||
    !cursorPlanSharesGrokQuota(cursor.planType)
  ) {
    return providers
  }
  const merged = {
    ...grok,
    monthly: cursor.monthly,
    buckets: cursor.buckets?.filter((bucket) => bucket.name !== CURSOR_MODELS_BUCKET_NAME),
    usageMetadata: { ...grok.usageMetadata, sharedGrokPlan: true }
  }
  return providers.filter((p) => p !== cursor).map((p) => (p === grok ? merged : p))
}
