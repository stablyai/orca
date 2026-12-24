import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import {
  formatRateLimitUserFacingError,
  getKnownRateLimitErrorKey
} from './rate-limit-user-facing-error'
import type { UsageCopyTranslate } from './usage-copy-translate'

const KIMI_SESSION_EXPIRED_KEYS: ReadonlySet<string> = new Set([
  'auto.lib.rateLimits.errors.kimiSessionExpiredLocal',
  'auto.lib.rateLimits.errors.kimiSessionExpiredWsl',
  'auto.lib.rateLimits.errors.kimiSessionExpiredWslDefault'
])

/** Kimi's expired-session copy, which names where to run kimi (this computer or a WSL distro); null for other errors. */
export function getKimiSessionExpiredMessage(
  p: { provider: string; error: string | null },
  t: UsageCopyTranslate
): string | null {
  if (p.provider !== 'kimi') {
    return null
  }
  const key = getKnownRateLimitErrorKey(p.error)
  return key && KIMI_SESSION_EXPIRED_KEYS.has(key)
    ? formatRateLimitUserFacingError(p.error, t)
    : null
}

export type DelegatedCliRefreshProvider = Extract<
  ProviderRateLimits['provider'],
  'grok' | 'kimi' | 'mistral-vibe'
>

export function getDelegatedCliRefreshProvider(p: {
  provider: string
  usageMetadata?: { failureKind?: string }
}): DelegatedCliRefreshProvider | null {
  if (p.usageMetadata?.failureKind !== 'delegated-refresh-required') {
    return null
  }
  // Only these providers require a CLI-run credential rotation; Claude reports the same kind in-app.
  return p.provider === 'grok' || p.provider === 'kimi' || p.provider === 'mistral-vibe'
    ? p.provider
    : null
}

/** Short status label telling the user which CLI to run so it can rotate its own credential. */
export function getDelegatedCliRefreshLabel(
  provider: DelegatedCliRefreshProvider,
  t: UsageCopyTranslate
): string {
  switch (provider) {
    case 'grok':
      return t('auto.components.status.bar.tooltip.e2c6a4f917', 'Run Grok to refresh')
    case 'kimi':
      return t('auto.components.status.bar.tooltip.f90b3d7a16', 'Run Kimi to refresh')
    case 'mistral-vibe':
      return t(
        'auto.components.status.bar.tooltip.mistralVibe.refresh.label',
        'Run Vibe to refresh'
      )
  }
}

export function getMistralVibeRefreshMessage(t: UsageCopyTranslate): string {
  return t(
    'auto.components.status.bar.tooltip.mistralVibe.refresh.message',
    'Run vibe in a terminal on the computer running Orca and wait for it to start, then retry usage.'
  )
}

export function getMuseUsageNotReportedLabel(t: UsageCopyTranslate): string {
  return t(
    'auto.components.status.bar.tooltip.muse.notReported.label',
    'No usage in this window yet'
  )
}
