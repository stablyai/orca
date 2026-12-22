import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import { hasUsageData } from './usage-provider-windows'

// Hide unavailable/unproven snapshots; retain configured providers through transient errors to avoid flicker.
export function isProviderConfigured(
  provider: ProviderRateLimits | null | undefined
): provider is ProviderRateLimits {
  // Older main processes may omit newer provider keys during HMR.
  if (provider == null) {
    return false
  }
  // A failed keyring probe alone doesn't establish a Vibe account.
  if (
    provider.provider === 'mistral-vibe' &&
    provider.usageMetadata?.failureKind === 'keychain-unavailable' &&
    !provider.usageMetadata.credentialSource
  ) {
    return false
  }
  // An API-key login with tracking on has today's spend to show in place of plan windows; chats
  // billing Google Cloud have that source to show.
  if (provider.status === 'unavailable') {
    return Boolean(provider.apiSpend || provider.usageMetadata?.chatBilledMethod)
  }
  // A refresh keeps the settled spend, which stays visible while it runs.
  if (provider.status === 'fetching' && !hasUsageData(provider) && !provider.apiSpend) {
    return false
  }
  return true
}
