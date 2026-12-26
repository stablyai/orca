import { describe, expect, it } from 'vitest'
import type { AutomationRunUsage } from './automation-run'
import { getAutomationTokenBreakdown } from './automation-token-breakdown'

function usage(overrides: Partial<AutomationRunUsage>): AutomationRunUsage {
  return {
    status: 'known',
    provider: 'claude',
    model: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedCostUsd: null,
    estimatedCostSource: null,
    providerSessionId: null,
    attribution: null,
    collectedAt: 0,
    unavailableReason: null,
    unavailableMessage: null,
    ...overrides
  }
}

const claude = usage({
  inputTokens: 100,
  cacheReadTokens: 900,
  cacheWriteTokens: 50,
  outputTokens: 20,
  totalTokens: 1070
})
// Codex input already contains the cached tokens, and output the reasoning tokens.
const codex = usage({
  provider: 'codex',
  inputTokens: 1000,
  cacheReadTokens: 800,
  outputTokens: 30,
  reasoningOutputTokens: 10,
  totalTokens: 1030
})

describe('getAutomationTokenBreakdown', () => {
  it('counts Codex cached input once when adding runs from both providers', () => {
    expect(getAutomationTokenBreakdown([claude, codex])).toEqual({
      newInputTokens: 300,
      cacheReadTokens: 1700,
      cacheWriteTokens: 50,
      outputTokens: 50
    })
  })

  it('gives no breakdown when the parts do not add up to the total', () => {
    expect(getAutomationTokenBreakdown([claude, { ...codex, totalTokens: 5000 }])).toBeNull()
  })
})
