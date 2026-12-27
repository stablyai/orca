import type { RateLimitBucket } from './rate-limit-types'

const GEMINI_BUCKET_ID_RE = /^gemini(?:-|$)/i
const GEMINI_GROUP_NAME_RE = /^gemini\b/i

export function isAntigravityPrimaryBucket(bucket: Pick<RateLimitBucket, 'id' | 'group'>): boolean {
  return bucket.id
    ? GEMINI_BUCKET_ID_RE.test(bucket.id)
    : GEMINI_GROUP_NAME_RE.test(bucket.group ?? '')
}

/** Primary (Gemini) buckets for rollups when present; otherwise all buckets (e.g. single-pool accounts). */
export function selectAntigravitySummaryBuckets<T extends RateLimitBucket>(
  buckets: readonly T[]
): readonly T[] {
  const primary = buckets.filter(isAntigravityPrimaryBucket)
  return primary.length > 0 ? primary : buckets
}
