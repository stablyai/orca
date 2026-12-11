type UsageRateLimitSource = {
  error: string | null
  usageMetadata?: { failureKind?: string; retryAtMs?: number }
}

export function isUsageRateLimitError(p: UsageRateLimitSource): boolean {
  const failureKind = p.usageMetadata?.failureKind
  // Structured failure kinds outrank wording that may only name the unread rate limits.
  if (failureKind && failureKind !== 'unknown') {
    return failureKind === 'rate-limited'
  }
  const message = p.error
  // Authentication-required errors describe unread rate limits, not exhausted quota.
  if (!message || /\bauthentication required\b/i.test(message)) {
    return false
  }
  return /\brate[- ]?limits?\b|\brate[- ]?limited\b/i.test(message)
}

/** Whole minutes until a stored Retry-After allows another check, or null when none is known. */
export function usageRetryMinutes(p: UsageRateLimitSource, nowMs: number): number | null {
  const retryAtMs = p.usageMetadata?.retryAtMs
  if (typeof retryAtMs !== 'number' || !Number.isFinite(retryAtMs)) {
    return null
  }
  const remainingMs = retryAtMs - nowMs
  // A window that already elapsed is no longer a reason for the check to stay parked.
  return remainingMs > 0 ? Math.ceil(remainingMs / 60_000) : null
}

/** True while a rate-limited read still carries a retry time, so its label changes as that time passes. */
export function hasPendingUsageRetry(p: UsageRateLimitSource): boolean {
  return isUsageRateLimitError(p) && usageRetryMinutes(p, Date.now()) !== null
}
