import type { RateLimitBucket, RateLimitWindow } from './rate-limit-types'

const GEMINI_BUCKET_ID_RE = /^gemini(?:-|$)/i
const GEMINI_GROUP_NAME_RE = /^gemini\b/i

export function isAntigravityPrimaryGroupName(groupName: string): boolean {
  return GEMINI_GROUP_NAME_RE.test(groupName)
}

export function isAntigravityPrimaryBucket(bucket: Pick<RateLimitBucket, 'id' | 'group'>): boolean {
  return typeof bucket.id === 'string' && bucket.id.length > 0
    ? GEMINI_BUCKET_ID_RE.test(bucket.id)
    : typeof bucket.group === 'string' && isAntigravityPrimaryGroupName(bucket.group)
}

/** True for third-party Antigravity pools (e.g. Claude/GPT) when a Gemini pool is also present. */
export function isAntigravitySecondaryBucket(
  buckets: readonly RateLimitBucket[] | undefined,
  window: RateLimitWindow
): boolean {
  if (!buckets?.length) {
    return false
  }
  let hasPrimary = false
  let matchesSecondary = false
  for (const bucket of buckets) {
    if (isAntigravityPrimaryBucket(bucket)) {
      hasPrimary = true
    } else if (bucket === window) {
      matchesSecondary = true
    }
  }
  return hasPrimary && matchesSecondary
}

/** Primary (Gemini) buckets for rollups when present; otherwise all buckets (e.g. single-pool accounts). */
export function selectAntigravitySummaryBuckets<T extends RateLimitBucket>(
  buckets: readonly T[]
): readonly T[] {
  const primary = buckets.filter(isAntigravityPrimaryBucket)
  return primary.length > 0 ? primary : buckets
}
