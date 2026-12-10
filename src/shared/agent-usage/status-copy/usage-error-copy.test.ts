import { describe, expect, it } from 'vitest'
import {
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel,
  isUsageStatusNotice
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
