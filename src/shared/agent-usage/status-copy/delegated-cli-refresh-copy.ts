import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import type { UsageCopyTranslate } from './usage-copy-translate'

export type DelegatedCliRefreshProvider = Extract<
  ProviderRateLimits['provider'],
  'grok' | 'kimi' | 'codebuddy' | 'mistral-vibe'
>

export function getDelegatedCliRefreshProvider(p: {
  provider: string
  usageMetadata?: { failureKind?: string }
}): DelegatedCliRefreshProvider | null {
  if (p.usageMetadata?.failureKind !== 'delegated-refresh-required') {
    return null
  }
  // Only these providers require a CLI-run credential rotation; Claude reports the same kind in-app.
  return p.provider === 'grok' ||
    p.provider === 'kimi' ||
    p.provider === 'codebuddy' ||
    p.provider === 'mistral-vibe'
    ? p.provider
    : null
}

/** Short status label telling the user which CLI to run so it can rotate its own credential. */
export function getDelegatedCliRefreshLabel(
  p: Parameters<typeof getDelegatedCliRefreshProvider>[0],
  t: UsageCopyTranslate
): string | null {
  if (p.provider === 'codebuddy' && p.usageMetadata?.failureKind === 'stale-token') {
    return t('auto.components.status.bar.tooltip.codebuddySigninExpiredLabel', 'Sign-in expired')
  }
  switch (getDelegatedCliRefreshProvider(p)) {
    case null:
      return null
    case 'grok':
      return t('auto.components.status.bar.tooltip.e2c6a4f917', 'Run Grok to refresh')
    case 'kimi':
      return t('auto.components.status.bar.tooltip.f90b3d7a16', 'Run Kimi to refresh')
    case 'codebuddy':
      return t(
        'auto.components.status.bar.tooltip.codebuddyRefreshLabel',
        'Run CodeBuddy to refresh'
      )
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
