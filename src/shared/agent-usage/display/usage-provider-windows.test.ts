import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../rate-limits/rate-limit-types'
import { hasUsageData } from './usage-provider-windows'

function ollamaReading(fields: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'ollama',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'temporary failure',
    status: 'error',
    ...fields
  }
}

describe('hasUsageData for Ollama', () => {
  it('recognizes a retained balance without usage windows', () => {
    expect(
      hasUsageData(
        ollamaReading({
          extraUsage: {
            unit: 'currency',
            balance: 8,
            currencyCode: 'USD',
            spent: 2,
            spendLimit: 10,
            spentPercent: 20,
            enabled: true,
            disabledReason: null,
            resetsAt: null
          }
        })
      )
    ).toBe(true)
  })

  it('recognizes retained totals without usage windows or a balance', () => {
    expect(
      hasUsageData(
        ollamaReading({
          ollamaUsageTotals: {
            spentUsd: 2,
            requestCount: 4,
            inputTokens: null,
            cachedInputTokens: null,
            outputTokens: null,
            purchasedBalanceUsd: null
          }
        })
      )
    ).toBe(true)
  })

  it('does not report usage when no Ollama reading is retained', () => {
    expect(hasUsageData(ollamaReading())).toBe(false)
  })
})
