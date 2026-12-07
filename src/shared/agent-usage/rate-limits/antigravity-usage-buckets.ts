import type { RateLimitBucket, RateLimitWindow } from './rate-limit-types'

const GEMINI_BUCKET_ID_RE = /^gemini(?:-|$)/i
const GEMINI_GROUP_NAME_RE = /^gemini\b/i

/** True when an Antigravity bucket belongs to its first-party Gemini quota pool. */
export function isAntigravityPrimaryBucket(bucket: Pick<RateLimitBucket, 'id' | 'group'>): boolean {
  if (bucket.id) {
    return GEMINI_BUCKET_ID_RE.test(bucket.id)
  }
  return GEMINI_GROUP_NAME_RE.test(bucket.group ?? '')
}

export function hasAntigravityPrimaryBucket(
  buckets: readonly Pick<RateLimitBucket, 'id' | 'group'>[] | undefined
): boolean {
  return Boolean(buckets?.some(isAntigravityPrimaryBucket))
}

/** True for third-party Antigravity pools (e.g. Claude/GPT) when a Gemini pool is also present. */
export function isAntigravitySecondaryBucket(
  buckets: readonly RateLimitBucket[] | undefined,
  window: RateLimitWindow
): boolean {
  if (!buckets?.length || !hasAntigravityPrimaryBucket(buckets)) {
    return false
  }
  return buckets.some((bucket) => bucket === window && !isAntigravityPrimaryBucket(bucket))
}

/** Primary (Gemini) buckets for rollups when present; otherwise all buckets (e.g. single-pool accounts). */
export function selectAntigravitySummaryBuckets<T extends RateLimitBucket>(
  buckets: readonly T[]
): readonly T[] {
  const primary = buckets.filter(isAntigravityPrimaryBucket)
  return primary.length > 0 ? primary : buckets
}
