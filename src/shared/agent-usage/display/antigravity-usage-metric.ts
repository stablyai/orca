import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../rate-limits/rate-limit-types'
import { clampUsedPercent } from './usage-percentage-display'
import { WEEKLY_WINDOW_MINUTES } from './usage-provider-windows'

export const ANTIGRAVITY_USAGE_METRICS = [
  'gemini-weekly',
  'claude-gpt-weekly',
  'five-hour'
] as const
export type AntigravityUsageMetric = (typeof ANTIGRAVITY_USAGE_METRICS)[number]
export const DEFAULT_ANTIGRAVITY_USAGE_METRIC = 'gemini-weekly'

const FIVE_HOUR_WINDOW_MINUTES = 300

export function normalizeAntigravityUsageMetric(value: unknown): AntigravityUsageMetric {
  return value === 'claude-gpt-weekly' || value === 'five-hour'
    ? value
    : DEFAULT_ANTIGRAVITY_USAGE_METRIC
}

function tightestBucket(buckets: RateLimitBucket[], minutes: number): RateLimitBucket | null {
  let tightest: RateLimitBucket | null = null
  for (const bucket of buckets) {
    if (
      bucket.windowMinutes === minutes &&
      (!tightest || clampUsedPercent(bucket.usedPercent) > clampUsedPercent(tightest.usedPercent))
    ) {
      tightest = bucket
    }
  }
  return tightest
}

function findWeeklyPool(
  buckets: RateLimitBucket[],
  id: string,
  legacyGroup: string
): RateLimitBucket | undefined {
  return buckets.find(
    (bucket) =>
      bucket.windowMinutes === WEEKLY_WINDOW_MINUTES &&
      (bucket.id === id || (!bucket.id && bucket.group?.toLowerCase() === legacyGroup))
  )
}

export function selectAntigravityUsageWindow(
  { buckets = [], weekly, session }: Pick<ProviderRateLimits, 'buckets' | 'weekly' | 'session'>,
  metric: AntigravityUsageMetric = DEFAULT_ANTIGRAVITY_USAGE_METRIC
): RateLimitWindow | null {
  const fiveHour =
    tightestBucket(buckets, FIVE_HOUR_WINDOW_MINUTES) ??
    (session?.windowMinutes === FIVE_HOUR_WINDOW_MINUTES ? session : null)
  const preferred =
    metric === 'five-hour'
      ? fiveHour
      : metric === 'claude-gpt-weekly'
        ? findWeeklyPool(buckets, '3p-weekly', 'claude and gpt models')
        : undefined

  return (
    preferred ??
    findWeeklyPool(buckets, 'gemini-weekly', 'gemini models') ??
    tightestBucket(buckets, WEEKLY_WINDOW_MINUTES) ??
    weekly ??
    fiveHour
  )
}
