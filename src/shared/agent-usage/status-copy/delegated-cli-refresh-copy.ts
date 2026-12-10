import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import type { UsageCopyTranslate } from './usage-copy-translate'

export type DelegatedCliRefreshSource = {
  provider: string
  usageMetadata?: { failureKind?: string }
}

type DelegatedCliProvider = Extract<ProviderRateLimits['provider'], 'grok' | 'kimi' | 'kiro'>

function getDelegatedCliRefreshProvider(p: DelegatedCliRefreshSource): DelegatedCliProvider | null {
  if (p.usageMetadata?.failureKind !== 'delegated-refresh-required') {
    return null
  }
  return p.provider === 'grok' || p.provider === 'kimi' || p.provider === 'kiro' ? p.provider : null
}

export function getDelegatedCliRefreshLabel(
  p: DelegatedCliRefreshSource,
  t: UsageCopyTranslate
): string | null {
  const provider = getDelegatedCliRefreshProvider(p)
  if (provider === 'grok') {
    return t('auto.components.status.bar.tooltip.e2c6a4f917', 'Run Grok to refresh')
  }
  if (provider === 'kimi') {
    return t('auto.components.status.bar.tooltip.f90b3d7a16', 'Run Kimi to refresh')
  }
  if (provider === 'kiro') {
    return t('auto.components.status.bar.tooltip.kiro.refresh.label', 'Run Kiro to refresh')
  }
  return null
}

export function getDelegatedCliRefreshMessage(
  p: DelegatedCliRefreshSource,
  t: UsageCopyTranslate,
  kimiSessionExpired: string | null
): string | null {
  const provider = getDelegatedCliRefreshProvider(p)
  if (provider === 'grok') {
    return t(
      'auto.components.status.bar.tooltip.d1b7f509ac',
      'Run grok in a terminal on the computer running Orca and wait for it to start. If prompted, complete sign-in, then retry usage. You do not need to send a chat message.'
    )
  }
  if (provider === 'kimi') {
    return (
      kimiSessionExpired ??
      t(
        'auto.components.status.bar.tooltip.a37e8c15d4',
        'Run kimi in a terminal on the computer running Orca and wait for it to start, then retry usage.'
      )
    )
  }
  if (provider === 'kiro') {
    return t(
      'auto.components.status.bar.tooltip.kiro.refresh.message',
      'Run kiro-cli in a terminal on the computer running Orca (or open Kiro), then retry usage.'
    )
  }
  return null
}
