import type { UsageRateLimitMetadata } from '../rate-limits/rate-limit-types'
import { getProviderDisplayName } from '../display/usage-provider-windows'
import { describeOwnerNotSetUp, getOwnerNotSetUpLabel } from './owner-not-set-up-copy'
import {
  formatRateLimitUserFacingError,
  getKnownRateLimitErrorKey
} from './rate-limit-user-facing-error'
import {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '../../agent-accounts/codex/codex-auth-errors'
import type { UsageCopyTranslate } from './usage-copy-translate'
import {
  getDelegatedCliRefreshLabel,
  getDelegatedCliRefreshProvider,
  getMuseUsageNotReportedLabel,
  getMistralVibeRefreshMessage
} from './delegated-cli-refresh-copy'
import {
  isClaudeUsageWaitingForClaude,
  isCodexUsageWaitingForCodex,
  isUsageWaitingForCli
} from './usage-waiting-for-cli'

/** The fields the copy reads; strings stay open so a phone can pass a newer host's kind, which gets the generic copy. */
export type UsageStatusCopySource = {
  provider: string
  error: string | null
  usageMetadata?: Pick<UsageRateLimitMetadata, 'ownerNotSetUp' | 'unverifiableOwner'> & {
    failureKind?: string
    credentialSource?: string
    refreshNeedsGhSetup?: boolean
  }
}

export function isUsageRateLimitError(p: UsageStatusCopySource): boolean {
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

const USAGE_AUTH_ERROR_PATTERNS = [
  // OAuth can name an upstream route; soften details only for credential/session failures.
  /\binvalid (?:authentication )?credentials?\b/i,
  /\b(?:no|missing|invalid|expired|stale|unavailable) (?:oauth )?(?:access token|refresh token|token|credentials?|auth(?:entication)? session|auth cookie)\b/i,
  /\b(?:access token|refresh token|token|credentials?|auth(?:entication)? session|auth cookie) (?:is |are |was |were |could not be |cannot be |can't be )?(?:missing|unavailable|invalid|expired|stale|used|refreshed|loaded|found)\b/i,
  /\bcredentials?[ -]file (?:is |was )?(?:missing|unavailable|invalid|expired|stale)\b/i,
  /\b(?:access token|refresh token|token|credentials?|auth(?:entication)? session|auth cookie) not (?:found|available)\b/i,
  /\b(?:token data|tokens?) (?:is |are )?not available\b/i,
  /\bauth (?:is missing|tokens are missing|does not expose)\b/i,
  /\bunauthori[sz]ed\b/i,
  /\bunauthenticated\b/i,
  /\bauthentication required\b/i,
  /\bplease reauthenticate\b/i,
  /\bsign in\b/i,
  /\blogged in to another account\b/i,
  /\bnot logged in\b/i,
  /\blog[ -]?in\b/i,
  /\blog(?:ged)? out\b/i
]

function isUsageAuthError(message: string | null): boolean {
  return Boolean(message && USAGE_AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(message)))
}

const KIMI_SESSION_EXPIRED_KEYS: ReadonlySet<string> = new Set([
  'auto.lib.rateLimits.errors.kimiSessionExpiredLocal',
  'auto.lib.rateLimits.errors.kimiSessionExpiredWsl',
  'auto.lib.rateLimits.errors.kimiSessionExpiredWslDefault'
])

/** Kimi's expired-session copy, which names where to run kimi (this computer or a WSL distro); null for other errors. */
function formatKimiSessionExpired(p: UsageStatusCopySource, t: UsageCopyTranslate): string | null {
  if (p.provider !== 'kimi') {
    return null
  }
  const key = getKnownRateLimitErrorKey(p.error)
  return key && KIMI_SESSION_EXPIRED_KEYS.has(key)
    ? formatRateLimitUserFacingError(p.error, t)
    : null
}

export { isClaudeUsageWaitingForClaude, isCodexUsageWaitingForCodex, isUsageWaitingForCli }

export function getProviderUsageStatusLabel(
  p: UsageStatusCopySource,
  t: UsageCopyTranslate
): string {
  if (p.usageMetadata?.ownerNotSetUp) {
    return getOwnerNotSetUpLabel(p.usageMetadata.ownerNotSetUp, t)
  }
  // Why: no refresh fixes an unverifiable owner or a login with no usage to read, so never say "Refresh failed".
  if (p.usageMetadata?.unverifiableOwner || isCodexUsageUnavailable(p)) {
    return t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')
  }
  if (p.usageMetadata?.refreshNeedsGhSetup) {
    return t('auto.components.status.bar.tooltip.copilot.cached.label', 'Cached usage')
  }
  const delegatedCliProvider = getDelegatedCliRefreshProvider(p)
  if (delegatedCliProvider) {
    return getDelegatedCliRefreshLabel(delegatedCliProvider, t)
  }
  if (isCodexUsageWaitingForCodex(p)) {
    return t('auto.components.status.bar.tooltip.codex.waiting.label', 'Updates when Codex runs')
  }
  if (p.usageMetadata?.failureKind === 'usage-not-reported') {
    return getMuseUsageNotReportedLabel(t)
  }
  if (p.usageMetadata?.failureKind === 'keychain-permission-needed') {
    return t('auto.components.status.bar.tooltip.cursor.permission.label', 'Not read yet')
  }
  if (p.provider === 'radius' && p.usageMetadata?.failureKind === 'missing-credentials') {
    return t('auto.components.status.bar.tooltip.radius.signIn.label', 'Sign in to Radius in Pi')
  }
  if (p.provider === 'claude') {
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
      case 'no-subscription':
      case 'usage-unavailable':
        return t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')
      // Why: the host reports this only for a selected account whose own profile has no login.
      case 'missing-credentials':
        return t('accounts.claude.usageSignInLabel', 'Sign in again')
      case 'missing-scope':
      case 'network':
      case 'parse':
      case 'rate-limited':
      case 'server':
      case 'unknown':
      case undefined:
        break
    }
  }
  if (p.usageMetadata?.failureKind === 'network') {
    return t('auto.components.status.bar.tooltip.f8f0f9d8cc', 'Network issue')
  }
  // Why before the rate-limit check: Codex wraps a revoked login as "failed to fetch codex rate limits".
  if (isCodexUsageSignInRequired(p)) {
    return t('accounts.codex.usageSignInLabel', 'Signed out')
  }
  // Rejected or expired keys/logins are auth failures; generic refresh-failure copy is misleading.
  if (
    (p.provider === 'minimax' ||
      p.provider === 'deepseek' ||
      p.provider === 'mistral-vibe' ||
      p.provider === 'opencode-go' ||
      p.provider === 'radius') &&
    p.usageMetadata?.failureKind === 'stale-token'
  ) {
    return t('auto.components.status.bar.tooltip.minimax.expired.label', 'Sign-in expired')
  }
  // Cursor-agent owns token rotation; signing into its CLI repairs expiry, not another Orca fetch.
  if (p.provider === 'cursor' && p.usageMetadata?.failureKind === 'stale-token') {
    return t('auto.components.status.bar.tooltip.cursor.expired.label', 'Sign-in expired')
  }
  // No subscription is settled account state; refresh-failure copy would imply a fetch problem.
  if (p.usageMetadata?.failureKind === 'no-subscription') {
    return t('auto.components.status.bar.tooltip.usage.noSubscription.label', 'No subscription')
  }
  if (isUsageRateLimitError(p)) {
    return t('auto.components.status.bar.tooltip.7ad719c4bf', 'Limited')
  }
  return t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')
}

// Why: Claude labels these "Usage unavailable", "Refreshing sign-in" or "Waiting for Claude session"; none needs the user.
const CLAUDE_NOTICE_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'cli-unavailable',
  'usage-unavailable',
  'deferred-by-live-session',
  'refreshable-credentials-without-token',
  'delegated-refresh-required'
])

/** Not a failure (not set up, unavailable, no subscription, still resolving): the chip shows "--", not the alert. */
export function isUsageStatusNotice(p: UsageStatusCopySource): boolean {
  const kind = p.usageMetadata?.failureKind
  return (
    Boolean(p.usageMetadata?.ownerNotSetUp || p.usageMetadata?.unverifiableOwner) ||
    kind === 'no-subscription' ||
    kind === 'usage-not-reported' ||
    kind === 'keychain-permission-needed' ||
    isCodexUsageUnavailable(p) ||
    (p.provider === 'claude' && kind !== undefined && CLAUDE_NOTICE_FAILURE_KINDS.has(kind))
  )
}

export function getProviderUsageErrorMessage(
  p: UsageStatusCopySource,
  t: UsageCopyTranslate
): string {
  const fallback = t('auto.components.status.bar.tooltip.2c35eca8d4', 'Unable to fetch usage')
  if (!p.error) {
    return fallback
  }
  // Why rebuilt here: the cached error keeps the language it was resolved in.
  if (p.usageMetadata?.ownerNotSetUp) {
    return describeOwnerNotSetUp(p.usageMetadata.ownerNotSetUp, t)
  }
  if (p.usageMetadata?.unverifiableOwner) {
    return p.error
  }
  if (p.usageMetadata?.refreshNeedsGhSetup) {
    return formatRateLimitUserFacingError(p.error, t)
  }
  const delegatedCliProvider = getDelegatedCliRefreshProvider(p)
  if (delegatedCliProvider === 'grok') {
    return t(
      'auto.components.status.bar.tooltip.d1b7f509ac',
      'Run grok in a terminal on the computer running Orca and wait for it to start. If prompted, complete sign-in, then retry usage. You do not need to send a chat message.'
    )
  }
  if (delegatedCliProvider === 'kimi') {
    return (
      formatKimiSessionExpired(p, t) ??
      t(
        'auto.components.status.bar.tooltip.a37e8c15d4',
        'Run kimi in a terminal on the computer running Orca and wait for it to start, then retry usage.'
      )
    )
  }
  if (delegatedCliProvider === 'mistral-vibe') {
    return getMistralVibeRefreshMessage(t)
  }
  if (isCodexUsageWaitingForCodex(p)) {
    return t(
      'auto.components.status.bar.tooltip.codex.waiting.message',
      'Codex usage updates the next time Codex runs.'
    )
  }
  if (p.usageMetadata?.failureKind === 'keychain-permission-needed') {
    return t(
      'auto.components.status.bar.tooltip.cursor.permission.message',
      "Refresh Cursor usage in Orca on the Mac to read it. macOS may ask about Cursor's Keychain entry. Choose Always Allow to be asked only once."
    )
  }
  if (p.provider === 'cursor' && p.usageMetadata?.failureKind === 'stale-token') {
    return t(
      'auto.components.status.bar.tooltip.cursor.expired.message',
      'Run cursor-agent login in a terminal on the computer running Orca, then retry usage.'
    )
  }
  if (p.provider === 'claude') {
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
      case 'server':
      case 'parse':
      case 'no-subscription':
      case 'usage-unavailable':
      case 'cli-unavailable':
        return t(
          'auto.components.status.bar.tooltip.a7517cccb6',
          'Claude usage is unavailable right now.'
        )
      case 'rate-limited':
      case 'unknown':
      case undefined:
        break
    }
  }
  if (isCodexUsageSignInRequired(p) || isCodexUsageUnavailable(p)) {
    return getProviderUsageStatusLabel(p, t)
  }
  // The entitlement verdict names the account state; generic auth copy would bury it.
  if (isUsageRateLimitError(p) || p.usageMetadata?.failureKind === 'no-subscription') {
    return formatRateLimitUserFacingError(p.error, t) || p.error
  }
  if (p.provider === 'deepseek' && p.usageMetadata?.failureKind === 'stale-token') {
    return t(
      'auto.components.status.bar.tooltip.deepseek.expired.apiKey',
      'DeepSeek API key was rejected. Replace it in Settings.'
    )
  }
  if (
    p.provider === 'radius' &&
    (p.usageMetadata?.failureKind === 'missing-credentials' ||
      p.usageMetadata?.failureKind === 'stale-token')
  ) {
    return t(
      'auto.components.status.bar.tooltip.radius.signIn.message',
      'Sign in to Radius in Pi with pi /login radius, then refresh usage. Orca reads Pi’s saved login and never refreshes it.'
    )
  }
  if (p.provider === 'minimax' && p.usageMetadata?.failureKind === 'stale-token') {
    return p.usageMetadata.credentialSource === 'api-key'
      ? t(
          'auto.components.status.bar.tooltip.minimax.expired.apiKey',
          'MiniMax API key expired. Replace it in Settings.'
        )
      : t(
          'auto.components.status.bar.tooltip.minimax.expired.cookie',
          'MiniMax session cookie expired. Replace it in Settings.'
        )
  }
  if (isUsageAuthError(p.error)) {
    const name = getProviderDisplayName(p.provider)
    return t(
      'auto.components.status.bar.tooltip.8418ec448d',
      '{{value0}} usage could not be refreshed. Agent sessions may still be signed in.',
      { value0: name }
    )
  }
  return formatRateLimitUserFacingError(p.error, t) || p.error
}
