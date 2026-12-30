import { isSameUsageSlot } from './account-usage-observations'
import type { ProviderRateLimits } from './rate-limit-types'

export function accountUsageDiagnostics(reading: ProviderRateLimits | null) {
  const metadata = reading?.usageMetadata
  const owner = metadata?.readingAccount
  const attempt = metadata?.attemptedAccount ?? metadata?.authFailureAccount
  const observedAt =
    owner &&
    reading &&
    reading.updatedAt > 0 &&
    Number.isFinite(new Date(reading.updatedAt).getTime())
      ? reading.updatedAt
      : null
  const failed =
    reading?.status === 'error' || Boolean(reading?.error) || Boolean(metadata?.failureKind)
  const failure =
    failed && (!owner || !attempt || isSameUsageSlot(owner, attempt))
      ? (metadata?.failureKind ?? 'unknown')
      : null
  const credits = observedAt !== null ? reading?.extraUsage : null
  return {
    observedAt,
    failure,
    creditsEmpty:
      credits?.unit === 'credits' && credits.unlimited === false && credits.balance === 0
  }
}
