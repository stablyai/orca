import { describe, expect, it } from 'vitest'
import {
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel,
  isUsageStatusNotice,
  type UsageStatusCopySource
} from './usage-error-copy'

const translate = (_key: string, fallback: string): string => fallback

describe('Codex usage-unavailable copy', () => {
  it('reads as a neutral notice, not a refresh failure, for an API-key login', () => {
    // Verbatim app-server rejection that classifyCodexApiKeyUsageRejection marks usage-unavailable.
    const usage = {
      provider: 'codex',
      error: 'chatgpt authentication required to read rate limits',
      usageMetadata: { failureKind: 'usage-unavailable' }
    }
    expect(getProviderUsageStatusLabel(usage, translate)).toBe('Usage unavailable')
    expect(getProviderUsageErrorMessage(usage, translate)).toBe('Usage unavailable')
    expect(isUsageStatusNotice(usage)).toBe(true)
  })
})

describe('Claude API-key / custom endpoint copy', () => {
  it('explains API key or custom endpoint billing instead of generic unavailability', () => {
    const apiKeyUsage: UsageStatusCopySource = {
      provider: 'claude',
      error: 'No subscription plan — API key billing',
      usageMetadata: { failureKind: 'usage-unavailable', apiKeyBilling: true }
    }
    expect(getProviderUsageStatusLabel(apiKeyUsage, translate)).toBe('API key / custom endpoint')
    expect(getProviderUsageErrorMessage(apiKeyUsage, translate)).toBe(
      'Using an API key or custom endpoint. Subscription usage limits do not apply.'
    )
    expect(isUsageStatusNotice(apiKeyUsage)).toBe(true)

    const genericUnavailable = {
      provider: 'claude',
      error: 'Claude usage is unavailable.',
      usageMetadata: { failureKind: 'usage-unavailable' }
    }
    expect(getProviderUsageStatusLabel(genericUnavailable, translate)).toBe('Usage unavailable')
    expect(getProviderUsageErrorMessage(genericUnavailable, translate)).toBe(
      'Claude usage is unavailable right now.'
    )
  })
})
