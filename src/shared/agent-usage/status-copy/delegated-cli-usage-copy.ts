import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import type { UsageCopyTranslate } from './usage-copy-translate'
import type { UsageStatusCopySource } from './usage-error-copy'

// Only these providers require a CLI-run credential rotation; Claude reports the same kind in-app.
export function getDelegatedCliRefreshProvider(
  p: UsageStatusCopySource
): Extract<ProviderRateLimits['provider'], 'grok' | 'kimi' | 'codebuddy'> | null {
  if (p.usageMetadata?.failureKind !== 'delegated-refresh-required') {
    return null
  }
  return p.provider === 'grok' || p.provider === 'kimi' || p.provider === 'codebuddy'
    ? p.provider
    : null
}

/** CodeBuddy's status label; null for other providers. */
export function getCodebuddyUsageStatusLabel(
  p: UsageStatusCopySource,
  delegatedCliProvider: 'grok' | 'kimi' | 'codebuddy' | null,
  t: UsageCopyTranslate
): string | null {
  if (delegatedCliProvider === 'codebuddy') {
    return t('auto.components.status.bar.tooltip.codebuddyRefreshLabel', 'Run CodeBuddy to refresh')
  }
  // A rejected CodeBuddy login needs a re-login, not another fetch.
  if (p.provider === 'codebuddy' && p.usageMetadata?.failureKind === 'stale-token') {
    return t('auto.components.status.bar.tooltip.codebuddySigninExpiredLabel', 'Sign-in expired')
  }
  return null
}
