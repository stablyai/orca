import type { UsageCopyTranslate } from './usage-copy-translate'

/** Error copy for pay-as-you-go API-key providers whose key was rejected with HTTP 401/403. */
export function getApiKeyProviderExpiredMessage(
  provider: string,
  t: UsageCopyTranslate
): string | null {
  if (provider === 'deepseek') {
    return t(
      'auto.components.status.bar.tooltip.deepseek.expired.apiKey',
      'DeepSeek API key was rejected. Replace it in Settings.'
    )
  }
  if (provider === 'openrouter') {
    return t(
      'auto.components.status.bar.tooltip.openrouter.expired.apiKey',
      'OpenRouter API key was rejected. Replace it in Settings.'
    )
  }
  return null
}
