import { describe, expect, it } from 'vitest'
import type { ClaudeUsageBreakdownRow, ClaudeUsageSummary } from '../analytics/claude-usage-types'
import type { CodexUsageBreakdownRow, CodexUsageSummary } from '../analytics/codex-usage-types'
import type { MuseUsageBreakdownRow, MuseUsageSummary } from '../analytics/muse-usage-types'
import type {
  OpenCodeUsageBreakdownRow,
  OpenCodeUsageSummary
} from '../analytics/opencode-usage-types'
import {
  customModelPricingEntryKey,
  matchCustomModelPricing,
  normalizeCustomModelPricingEntries,
  removeCustomModelPricingEntry,
  resolveClaudeUsageCosts,
  resolveCodexUsageCosts,
  resolveMuseUsageCosts,
  resolveOpenCodeUsageCosts,
  upsertCustomModelPricingEntry,
  type CustomModelPricingEntry
} from './custom-model-pricing'

function makeClaudeSummary(overrides: Partial<ClaudeUsageSummary> = {}): ClaudeUsageSummary {
  return {
    scope: 'all',
    range: '30d',
    sessions: 2,
    turns: 4,
    zeroCacheReadTurns: 1,
    inputTokens: 1_000_000,
    outputTokens: 500_000,
    cacheReadTokens: 2_000_000,
    cacheWriteTokens: 1_000_000,
    cacheReuseRate: 0.5,
    estimatedCostUsd: null,
    hasUnpricedModels: true,
    topModel: 'gpt-6-astra',
    topProject: 'orca',
    hasAnyClaudeData: true,
    ...overrides
  }
}

describe('custom model pricing', () => {
  it('never widens an invalid endpoint to a global price', () => {
    const entry = { modelId: 'm', provider: 'all', inputPerMillionUsd: 1, outputPerMillionUsd: 2 }
    expect(normalizeCustomModelPricingEntries([{ ...entry, endpoint: 'a'.repeat(257) }])).toEqual(
      []
    )
    expect(normalizeCustomModelPricingEntries([{ ...entry, endpoint: '/' }])).toEqual([])
    expect(normalizeCustomModelPricingEntries([{ ...entry, endpoint: '' }])).toEqual([entry])
  })

  it('prices custom models used through Claude Code and updates partial-estimate state', () => {
    const astraRow: ClaudeUsageBreakdownRow = {
      key: 'gpt-6-astra',
      label: 'gpt-6-astra',
      sessions: 1,
      turns: 2,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cacheReadTokens: 2_000_000,
      cacheWriteTokens: 1_000_000,
      estimatedCostUsd: null
    }
    const unknownRow: ClaudeUsageBreakdownRow = {
      key: 'local-preview',
      label: 'local-preview',
      sessions: 1,
      turns: 1,
      inputTokens: 250_000,
      outputTokens: 50_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCostUsd: null
    }
    const entries: CustomModelPricingEntry[] = [
      {
        modelId: 'gpt-6-astra',
        provider: 'claude',
        inputPerMillionUsd: 10,
        outputPerMillionUsd: 50,
        cacheReadPerMillionUsd: 1,
        cacheWritePerMillionUsd: 12.5
      }
    ]

    // 1M * $10 + 0.5M * $50 + 2M * $1 + 1M * $12.5 = $49.50
    const partial = resolveClaudeUsageCosts(makeClaudeSummary(), [astraRow, unknownRow], entries)
    expect(partial.modelBreakdown[0].estimatedCostUsd).toBeCloseTo(49.5, 6)
    expect(partial.modelBreakdown[0].pricingSource).toBe('custom')
    expect(partial.modelBreakdown[1].estimatedCostUsd).toBeNull()
    expect(partial.modelBreakdown[1].pricingSource).toBe('unpriced')
    expect(partial.summary?.estimatedCostUsd).toBeCloseTo(49.5, 6)
    expect(partial.summary?.hasUnpricedModels).toBe(true)

    const complete = resolveClaudeUsageCosts(makeClaudeSummary(), [astraRow], entries)
    expect(complete.summary?.estimatedCostUsd).toBeCloseTo(49.5, 6)
    expect(complete.summary?.hasUnpricedModels).toBe(false)
  })

  it('distinguishes explicitly configured $0 rates from unknown pricing and restores built-in rates on removal', () => {
    const sonnetRow: ClaudeUsageBreakdownRow = {
      key: 'claude-sonnet-4-6',
      label: 'claude-sonnet-4-6',
      sessions: 1,
      turns: 2,
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCostUsd: 4.5
    }
    const zeroEntry: CustomModelPricingEntry = {
      modelId: 'claude-sonnet-4-6',
      provider: 'claude',
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0
    }
    const withZero = resolveClaudeUsageCosts(
      makeClaudeSummary({ estimatedCostUsd: 4.5, hasUnpricedModels: false }),
      [sonnetRow],
      [zeroEntry]
    )
    expect(withZero.summary?.estimatedCostUsd).toBe(0)
    expect(withZero.summary?.hasUnpricedModels).toBe(false)
    expect(withZero.modelBreakdown[0].isExplicitZeroRate).toBe(true)

    const afterRemove = removeCustomModelPricingEntry(
      [zeroEntry],
      customModelPricingEntryKey(zeroEntry)
    )
    const restored = resolveClaudeUsageCosts(
      makeClaudeSummary({ estimatedCostUsd: 4.5, hasUnpricedModels: false }),
      [sonnetRow],
      afterRemove
    )
    expect(restored.summary?.estimatedCostUsd).toBe(4.5)
    expect(restored.modelBreakdown[0].pricingSource).toBe('builtin')
  })

  it('applies provider and endpoint scoping precedence without double-counting cached tokens', () => {
    const entries = normalizeCustomModelPricingEntries([
      { modelId: 'gpt-6-astra', provider: 'all', inputPerMillionUsd: 5, outputPerMillionUsd: 20 },
      {
        modelId: 'gpt-6-astra',
        provider: 'codex',
        inputPerMillionUsd: 8,
        outputPerMillionUsd: 40,
        cacheReadPerMillionUsd: 0.4
      },
      {
        modelId: 'gpt-6-astra',
        provider: 'opencode',
        endpoint: 'openrouter',
        inputPerMillionUsd: 12,
        outputPerMillionUsd: 60,
        cacheReadPerMillionUsd: 2,
        cacheWritePerMillionUsd: 15
      }
    ])

    expect(matchCustomModelPricing(entries, 'claude', 'gpt-6-astra')?.inputPerMillionUsd).toBe(5)
    expect(matchCustomModelPricing(entries, 'codex', 'gpt-6-astra')?.inputPerMillionUsd).toBe(8)
    expect(
      matchCustomModelPricing(entries, 'opencode', 'openrouter/gpt-6-astra')?.inputPerMillionUsd
    ).toBe(12)
    expect(matchCustomModelPricing(entries, 'opencode', 'openai/gpt-6-astra')).toBeNull()
    expect(matchCustomModelPricing(entries, 'claude', 'unknown')).toBeNull()

    // Codex cachedInputTokens is a subset of inputTokens: 600k uncached + 400k cached + 500k output.
    const codexRow: CodexUsageBreakdownRow = {
      key: 'gpt-6-astra',
      label: 'gpt-6-astra',
      sessions: 1,
      events: 2,
      inputTokens: 1_000_000,
      cachedInputTokens: 400_000,
      outputTokens: 500_000,
      reasoningOutputTokens: 100_000,
      totalTokens: 1_500_000,
      estimatedCostUsd: null,
      hasInferredPricing: false
    }
    const codexSummary: CodexUsageSummary = {
      scope: 'all',
      range: '30d',
      sessions: 1,
      events: 2,
      inputTokens: 1_000_000,
      cachedInputTokens: 400_000,
      outputTokens: 500_000,
      reasoningOutputTokens: 100_000,
      totalTokens: 1_500_000,
      estimatedCostUsd: null,
      hasUnpricedModels: true,
      topModel: 'gpt-6-astra',
      topProject: 'orca',
      hasAnyCodexData: true
    }
    const codexResolved = resolveCodexUsageCosts(codexSummary, [codexRow], entries)
    // 0.6M * 8 + 0.4M * 0.4 + 0.5M * 40 = 4.8 + 0.16 + 20 = 24.96
    expect(codexResolved.summary?.estimatedCostUsd).toBeCloseTo(24.96, 6)

    // OpenCode: 1M input (200k uncached, 500k cache read, 300k cache write) + 200k output + 100k reasoning.
    const ocRow: OpenCodeUsageBreakdownRow = {
      key: 'openrouter/gpt-6-astra',
      label: 'openrouter/gpt-6-astra',
      sessions: 1,
      events: 3,
      inputTokens: 1_000_000,
      cachedInputTokens: 800_000,
      cacheWriteInputTokens: 300_000,
      outputTokens: 200_000,
      reasoningOutputTokens: 100_000,
      totalTokens: 1_300_000,
      estimatedCostUsd: null
    }
    const ocSummary: OpenCodeUsageSummary = {
      scope: 'all',
      range: '30d',
      sessions: 1,
      events: 3,
      inputTokens: 1_000_000,
      cachedInputTokens: 800_000,
      outputTokens: 200_000,
      reasoningOutputTokens: 100_000,
      totalTokens: 1_300_000,
      estimatedCostUsd: null,
      topModel: 'openrouter/gpt-6-astra',
      topProject: 'orca',
      hasAnyOpenCodeData: true
    }
    const ocResolved = resolveOpenCodeUsageCosts(ocSummary, [ocRow], entries)
    // 0.2M * 12 + 0.5M * 2 + 0.3M * 15 + 0.3M * 60 = 2.4 + 1 + 4.5 + 18 = 25.9
    expect(ocResolved.summary?.estimatedCostUsd).toBeCloseTo(25.9, 6)
    expect(ocResolved.summary?.hasUnpricedModels).toBe(false)

    // Muse: custom rate prices Muse models without double-counting cached input.
    const museRow: MuseUsageBreakdownRow = {
      key: 'muse-custom',
      label: 'muse-custom',
      sessions: 1,
      events: 1,
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      outputTokens: 200_000,
      reasoningOutputTokens: 50_000,
      totalTokens: 1_200_000
    }
    const museSummary: MuseUsageSummary = {
      scope: 'all',
      range: '30d',
      sessions: 1,
      events: 1,
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      outputTokens: 200_000,
      reasoningOutputTokens: 50_000,
      totalTokens: 1_200_000,
      topModel: 'muse-custom',
      topProject: 'orca',
      hasAnyMuseData: true
    }
    const museEntries = upsertCustomModelPricingEntry([], {
      modelId: 'muse-custom',
      provider: 'muse',
      inputPerMillionUsd: 2,
      outputPerMillionUsd: 10,
      cacheReadPerMillionUsd: 0.2
    })
    const museResolved = resolveMuseUsageCosts(museSummary, [museRow], museEntries)
    // 0.5M * 2 + 0.5M * 0.2 + 0.2M * 10 = 1 + 0.1 + 2 = 3.1
    expect(museResolved.summary?.estimatedCostUsd).toBeCloseTo(3.1, 6)
    expect(museResolved.summary?.hasUnpricedModels).toBe(false)
  })

  it('drops invalid rates and deduplicates entries during normalization', () => {
    const normalized = normalizeCustomModelPricingEntries([
      { modelId: ' ', provider: 'claude', inputPerMillionUsd: 1, outputPerMillionUsd: 2 },
      { modelId: 'bad-neg', provider: 'claude', inputPerMillionUsd: -1, outputPerMillionUsd: 2 },
      {
        modelId: 'bad-nan',
        provider: 'claude',
        inputPerMillionUsd: Number.NaN,
        outputPerMillionUsd: 2
      },
      {
        modelId: 'gpt-6-astra',
        provider: 'claude',
        endpoint: '/openrouter/',
        inputPerMillionUsd: 3,
        outputPerMillionUsd: 9
      },
      {
        modelId: 'gpt-6-astra',
        provider: 'claude',
        endpoint: 'openrouter',
        inputPerMillionUsd: 4,
        outputPerMillionUsd: 12
      }
    ])
    expect(normalized).toEqual([
      {
        modelId: 'gpt-6-astra',
        provider: 'claude',
        endpoint: 'openrouter',
        inputPerMillionUsd: 4,
        outputPerMillionUsd: 12
      }
    ])
  })

  it('preserves incomplete-cost status across OpenCode models until the unpriced model is overridden', () => {
    const summary: OpenCodeUsageSummary = {
      scope: 'all',
      range: '30d',
      sessions: 2,
      events: 3,
      inputTokens: 200_000,
      cachedInputTokens: 0,
      outputTokens: 50_000,
      reasoningOutputTokens: 0,
      totalTokens: 250_000,
      estimatedCostUsd: 0.4,
      hasUnpricedModels: true,
      topModel: 'mixed-model',
      topProject: 'orca',
      hasAnyOpenCodeData: true
    }
    const rows: OpenCodeUsageBreakdownRow[] = [
      {
        key: 'mixed-model',
        label: 'mixed-model',
        sessions: 1,
        events: 2,
        inputTokens: 100_000,
        cachedInputTokens: 0,
        outputTokens: 25_000,
        reasoningOutputTokens: 0,
        totalTokens: 125_000,
        estimatedCostUsd: 0.25,
        hasUnpricedModels: true
      },
      {
        key: 'priced-model',
        label: 'priced-model',
        sessions: 1,
        events: 1,
        inputTokens: 100_000,
        cachedInputTokens: 0,
        outputTokens: 25_000,
        reasoningOutputTokens: 0,
        totalTokens: 125_000,
        estimatedCostUsd: 0.15,
        hasUnpricedModels: false
      }
    ]

    // Without overrides, partial missing-cost status is preserved.
    const noOverrides = resolveOpenCodeUsageCosts(summary, rows, [])
    expect(noOverrides.summary?.hasUnpricedModels).toBe(true)

    // Overriding another model must not clear mixed-model's incomplete-cost status.
    const otherOverride = upsertCustomModelPricingEntry([], {
      modelId: 'priced-model',
      provider: 'opencode',
      inputPerMillionUsd: 1,
      outputPerMillionUsd: 2
    })
    const partialOverride = resolveOpenCodeUsageCosts(summary, rows, otherOverride)
    expect(partialOverride.summary?.hasUnpricedModels).toBe(true)

    // Overriding the partially unpriced model resolves its missing usage completely.
    const fullOverride = upsertCustomModelPricingEntry(otherOverride, {
      modelId: 'mixed-model',
      provider: 'opencode',
      inputPerMillionUsd: 2,
      outputPerMillionUsd: 4
    })
    const resolvedAll = resolveOpenCodeUsageCosts(summary, rows, fullOverride)
    expect(resolvedAll.summary?.hasUnpricedModels).toBe(false)
  })
})
