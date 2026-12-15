import { formatRateLimitUserFacingError } from './rate-limit-user-facing-error'
import type { UsageCopyTranslate } from './usage-copy-translate'
import type { UsageStatusCopySource } from './usage-error-copy'

export function getClaudeUsageStatusLabel(
  p: UsageStatusCopySource,
  t: UsageCopyTranslate
): string | null {
  switch (p.usageMetadata?.failureKind) {
    // Why: only an older host, which still defers a refresh for a live session, reports this.
    case 'deferred-by-live-session':
      return t('auto.components.status.bar.tooltip.0d8d7cfe15', 'Waiting for Claude session')
    case 'stale-token':
      return t(
        'auto.components.status.bar.tooltip.claude.waiting.label',
        'Updates when Claude runs'
      )
    // Why: Orca never refreshes a Claude login; only an older host that still does reports these.
    case 'refreshable-credentials-without-token':
    case 'delegated-refresh-required':
      return t('auto.components.status.bar.tooltip.1804cd8c3f', 'Refreshing sign-in')
    case 'keychain-unavailable':
      return t('auto.components.status.bar.tooltip.bf2e739f18', 'Sign-in unavailable')
    case 'cli-unavailable':
      return t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')
    case 'usage-unavailable':
      return p.usageMetadata?.apiKeyBilling
        ? t(
            'auto.components.status.bar.tooltip.claude.apiKeyBilling.label',
            'API key / custom endpoint'
          )
        : t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')
    // Why: the host reports this only for a selected account whose own profile has no login.
    case 'missing-credentials':
      return t('accounts.claude.usageSignInLabel', 'Sign in again')
    case 'missing-scope':
    case 'network':
    case 'no-subscription':
    case 'parse':
    case 'rate-limited':
    case 'server':
    case 'unknown':
    case undefined:
    default:
      return null
  }
}

export function getClaudeUsageErrorMessage(
  p: UsageStatusCopySource,
  t: UsageCopyTranslate
): string | null {
  switch (p.usageMetadata?.failureKind) {
    // Why: only an older host, which still defers a refresh for a live session, reports this.
    case 'deferred-by-live-session':
      return t(
        'auto.components.status.bar.tooltip.3d3c9c0c1f',
        'Claude usage will refresh after the live Claude terminal rotates its credentials.'
      )
    case 'stale-token':
      return t(
        'auto.components.status.bar.tooltip.claude.waiting.message',
        'Claude usage updates the next time Claude runs.'
      )
    case 'refreshable-credentials-without-token':
    case 'delegated-refresh-required':
      return t(
        'auto.components.status.bar.tooltip.42fdd4da1d',
        'Claude sign-in is being refreshed. Agent sessions may still be signed in.'
      )
    case 'missing-scope':
      return formatRateLimitUserFacingError(p.error, t) || p.error
    case 'network':
      return t(
        'auto.components.status.bar.tooltip.c06c1d215d',
        'Claude usage could not be refreshed because the network request failed.'
      )
    case 'keychain-unavailable':
      return t(
        'auto.components.status.bar.tooltip.cabdc2a9e0',
        'Claude sign-in credentials could not be read.'
      )
    case 'missing-credentials':
      return t('accounts.claude.usageSignInMessage', 'This account needs you to sign in again.')
    case 'usage-unavailable':
      return p.usageMetadata?.apiKeyBilling
        ? t(
            'auto.components.status.bar.tooltip.claude.apiKeyBilling.message',
            'Using an API key or custom endpoint. Subscription usage limits do not apply.'
          )
        : t(
            'auto.components.status.bar.tooltip.a7517cccb6',
            'Claude usage is unavailable right now.'
          )
    case 'server':
    case 'parse':
    case 'cli-unavailable':
      return t(
        'auto.components.status.bar.tooltip.a7517cccb6',
        'Claude usage is unavailable right now.'
      )
    case 'no-subscription':
    case 'rate-limited':
    case 'unknown':
    case undefined:
    default:
      return null
  }
}
