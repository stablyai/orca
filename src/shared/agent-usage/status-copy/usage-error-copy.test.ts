import { describe, expect, it } from 'vitest'
import type { UsageCopyTranslate } from './usage-copy-translate'
import { getProviderUsageStatusLabel } from './usage-error-copy'

const t: UsageCopyTranslate = (_key, fallback) => fallback

describe('getProviderUsageStatusLabel', () => {
  it('labels mistral-vibe stale-token failures as Sign-in expired', () => {
    expect(
      getProviderUsageStatusLabel(
        {
          provider: 'mistral-vibe',
          error: 'Mistral API key was rejected (HTTP 401)',
          usageMetadata: { failureKind: 'stale-token' }
        },
        t
      )
    ).toBe('Sign-in expired')
  })

  it('labels opencode-go stale-token failures as Sign-in expired', () => {
    expect(
      getProviderUsageStatusLabel(
        {
          provider: 'opencode-go',
          error: 'The OpenCode Go API key was rejected.',
          usageMetadata: { failureKind: 'stale-token' }
        },
        t
      )
    ).toBe('Sign-in expired')
  })

  it('keeps generic Refresh failed for non-auth failures', () => {
    expect(
      getProviderUsageStatusLabel(
        {
          provider: 'mistral-vibe',
          error: 'Server error',
          usageMetadata: { failureKind: 'server' }
        },
        t
      )
    ).toBe('Refresh failed')
  })
})
