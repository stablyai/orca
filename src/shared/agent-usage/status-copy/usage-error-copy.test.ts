import { describe, expect, it } from 'vitest'
import {
  getProviderUsageStatusLabel,
  isUsageRateLimitError,
  isUsageStatusNotice
} from './usage-error-copy'

const translate = (_key: string, fallback: string): string => fallback

describe('Claude missing-scope and aborted fetch copy', () => {
  it('treats Claude missing-scope as a neutral Usage unavailable notice', () => {
    const usage = {
      provider: 'claude',
      error: 'Claude usage updates the next time Claude runs.',
      usageMetadata: { failureKind: 'missing-scope' }
    }
    expect(getProviderUsageStatusLabel(usage, translate)).toBe('Usage unavailable')
    expect(isUsageStatusNotice(usage)).toBe(true)
    expect(isUsageRateLimitError(usage)).toBe(false)
  })

  it('does not classify aborted fetches as rate-limited', () => {
    const aborted = {
      provider: 'claude',
      error: 'Rate-limit fetch aborted'
    }
    expect(isUsageRateLimitError(aborted)).toBe(false)
    expect(getProviderUsageStatusLabel(aborted, translate)).not.toBe('Limited')
  })
})
