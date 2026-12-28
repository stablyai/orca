import type { ProviderRateLimits } from './rate-limit-types'

const ANTIGRAVITY_ACCOUNT_UNCONFIRMED_REASON =
  'Antigravity usage is not available. Orca could not confirm which account it belongs to. Refresh usage to try again.'

const ANTIGRAVITY_ACCOUNTS_UNREADABLE_REASON =
  'Antigravity usage is not available. Orca could not read your saved Antigravity accounts. See Settings > AI Provider Accounts for the reason.'

/** Settled stand-in for quota whose login still could not be confirmed after the retries. */
export function antigravityAccountUnconfirmedUsage(
  authProvenance: string | undefined,
  accountsUnreadable = false
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: accountsUnreadable
      ? ANTIGRAVITY_ACCOUNTS_UNREADABLE_REASON
      : ANTIGRAVITY_ACCOUNT_UNCONFIRMED_REASON,
    status: 'error',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind: 'usage-unavailable',
      ...(authProvenance ? { authProvenance } : {})
    }
  }
}
