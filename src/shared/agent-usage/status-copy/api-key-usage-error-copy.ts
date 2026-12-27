import type { UsageCopyTranslate } from './usage-copy-translate'

type ExpiredCredentialSource = {
  provider: string
  usageMetadata?: { failureKind?: string; credentialSource?: string }
}

/** User-facing guidance for API-key and cookie providers whose saved credential was rejected. */
export function getApiKeyUsageExpiredMessage(
  p: ExpiredCredentialSource,
  t: UsageCopyTranslate
): string | null {
  if (p.usageMetadata?.failureKind !== 'stale-token') {
    return null
  }
  if (p.provider === 'deepseek') {
    return t(
      'auto.components.status.bar.tooltip.deepseek.expired.apiKey',
      'DeepSeek API key was rejected. Replace it in Settings.'
    )
  }
  if (p.provider === 'bf16') {
    return t(
      'auto.components.status.bar.tooltip.bf16.expired.apiKey',
      'bf16.ai API key was rejected. Replace it in Settings.'
    )
  }
  if (p.provider === 'minimax') {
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
  return null
}
