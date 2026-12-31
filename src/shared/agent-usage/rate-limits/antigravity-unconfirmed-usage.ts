import type { ProviderRateLimits } from './rate-limit-types'

const ANTIGRAVITY_ACCOUNT_UNCONFIRMED_REASON =
  'Antigravity usage is not available. Orca could not confirm which account it belongs to. Refresh usage to try again.'

/** Settled stand-in for quota whose login still could not be confirmed after the retries. */
export function antigravityAccountUnconfirmedUsage(
  authProvenance: string | undefined
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: ANTIGRAVITY_ACCOUNT_UNCONFIRMED_REASON,
    status: 'error',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind: 'usage-unavailable',
      ...(authProvenance ? { authProvenance } : {})
    }
  }
}

export const UNATTRIBUTED_ACCOUNTS_UNREADABLE_SUFFIX = ':accounts-unreadable'

export function isUnattributedAntigravityReading(
  limits: ProviderRateLimits | null | undefined
): boolean {
  return (
    limits?.provider === 'antigravity' &&
    Boolean(limits.usageMetadata?.authProvenance?.endsWith(UNATTRIBUTED_ACCOUNTS_UNREADABLE_SUFFIX))
  )
}
