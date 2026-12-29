import type { ClaudeUsageBreakdownRow, ClaudeUsageSummary } from '../analytics/claude-usage-types'
import type { CodexUsageBreakdownRow, CodexUsageSummary } from '../analytics/codex-usage-types'
import type { MuseUsageBreakdownRow, MuseUsageSummary } from '../analytics/muse-usage-types'
import type {
  OpenCodeUsageBreakdownRow,
  OpenCodeUsageSummary
} from '../analytics/opencode-usage-types'
import {
  calculateCustomModelCostUsd,
  isExplicitZeroPricing,
  matchCustomModelPricing,
  type CustomModelPricingEntry,
  type CustomPricingTokenBuckets,
  type ModelPricingSource,
  type ResolvedModelPricing,
  type UsageAnalyticsProvider
} from './custom-model-pricing'

function clampNonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function claudeRowTokens(row: ClaudeUsageBreakdownRow): CustomPricingTokenBuckets {
  return {
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens
  }
}

function codexOrMuseRowTokens(
  row: Pick<CodexUsageBreakdownRow, 'inputTokens' | 'cachedInputTokens' | 'outputTokens'>
): CustomPricingTokenBuckets {
  const input = clampNonNegative(row.inputTokens)
  const cached = Math.min(clampNonNegative(row.cachedInputTokens), input)
  // Cached tokens are included inside inputTokens; subtract to avoid double-charging.
  return {
    inputTokens: Math.max(input - cached, 0),
    outputTokens: clampNonNegative(row.outputTokens),
    cacheReadTokens: cached
  }
}

function openCodeRowTokens(row: OpenCodeUsageBreakdownRow): CustomPricingTokenBuckets {
  const input = clampNonNegative(row.inputTokens)
  const cached = Math.min(clampNonNegative(row.cachedInputTokens), input)
  const cacheWrite = Math.min(clampNonNegative(row.cacheWriteInputTokens), cached)
  const cacheRead = Math.max(cached - cacheWrite, 0)
  // OpenCode reports reasoning apart from output; bill both under output rate.
  return {
    inputTokens: Math.max(input - cached, 0),
    outputTokens: clampNonNegative(row.outputTokens) + clampNonNegative(row.reasoningOutputTokens),
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite
  }
}

function resolveRows<Row>(
  provider: UsageAnalyticsProvider,
  rows: readonly Row[],
  entries: readonly CustomModelPricingEntry[] | null | undefined,
  getKey: (row: Row) => string,
  getBuiltinCost: (row: Row) => number | null,
  getTotalTokens: (row: Row) => number,
  getTokenBuckets: (row: Row) => CustomPricingTokenBuckets,
  getRowHasUnpriced?: (row: Row) => boolean
): {
  rows: (Row & ResolvedModelPricing)[]
  estimatedCostUsd: number | null
  hasUnpricedModels: boolean
  hasCustomPricing: boolean
} {
  let totalCost = 0
  let hasAnyPricedRow = false
  let hasUnpricedModels = false
  let hasCustomPricing = false

  const resolvedRows = rows.map((row) => {
    const matchedEntry = matchCustomModelPricing(entries, provider, getKey(row))
    let estimatedCostUsd: number | null
    let pricingSource: ModelPricingSource
    let isExplicitZeroRate = false

    if (matchedEntry) {
      estimatedCostUsd = calculateCustomModelCostUsd(getTokenBuckets(row), matchedEntry)
      pricingSource = 'custom'
      isExplicitZeroRate = estimatedCostUsd === 0 && isExplicitZeroPricing(matchedEntry)
      hasCustomPricing = true
    } else {
      const builtin = getBuiltinCost(row)
      if (builtin !== null) {
        estimatedCostUsd = builtin
        pricingSource = 'builtin'
        if (getRowHasUnpriced?.(row)) {
          hasUnpricedModels = true
        }
      } else {
        estimatedCostUsd = null
        pricingSource = 'unpriced'
      }
    }

    if (estimatedCostUsd !== null) {
      hasAnyPricedRow = true
      totalCost += estimatedCostUsd
    } else if (getTotalTokens(row) > 0) {
      hasUnpricedModels = true
    }

    return {
      ...row,
      estimatedCostUsd,
      pricingSource,
      matchedEntry,
      isExplicitZeroRate
    }
  })

  return {
    rows: resolvedRows,
    estimatedCostUsd: hasAnyPricedRow ? totalCost : null,
    hasUnpricedModels,
    hasCustomPricing
  }
}

export type ResolvedClaudeUsageRow = ClaudeUsageBreakdownRow & ResolvedModelPricing
export type ResolvedCodexUsageRow = CodexUsageBreakdownRow & ResolvedModelPricing
export type ResolvedOpenCodeUsageRow = OpenCodeUsageBreakdownRow & ResolvedModelPricing
export type ResolvedMuseUsageRow = MuseUsageBreakdownRow & ResolvedModelPricing

export function resolveClaudeUsageCosts(
  summary: ClaudeUsageSummary | null,
  modelBreakdown: readonly ClaudeUsageBreakdownRow[],
  entries: readonly CustomModelPricingEntry[] | null | undefined
): {
  summary: ClaudeUsageSummary | null
  modelBreakdown: ResolvedClaudeUsageRow[]
  hasCustomPricing: boolean
} {
  const resolved = resolveRows(
    'claude',
    modelBreakdown,
    entries,
    (row) => row.key,
    (row) => row.estimatedCostUsd,
    (row) => row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens,
    claudeRowTokens
  )
  if (!summary || modelBreakdown.length === 0 || !resolved.hasCustomPricing) {
    return {
      summary,
      modelBreakdown: resolved.rows,
      hasCustomPricing: resolved.hasCustomPricing
    }
  }
  return {
    summary: {
      ...summary,
      estimatedCostUsd: resolved.estimatedCostUsd,
      hasUnpricedModels: resolved.hasUnpricedModels
    },
    modelBreakdown: resolved.rows,
    hasCustomPricing: true
  }
}

export function resolveCodexUsageCosts(
  summary: CodexUsageSummary | null,
  modelBreakdown: readonly CodexUsageBreakdownRow[],
  entries: readonly CustomModelPricingEntry[] | null | undefined
): {
  summary: CodexUsageSummary | null
  modelBreakdown: ResolvedCodexUsageRow[]
  hasCustomPricing: boolean
} {
  const resolved = resolveRows(
    'codex',
    modelBreakdown,
    entries,
    (row) => row.key,
    (row) => row.estimatedCostUsd,
    (row) => row.totalTokens,
    codexOrMuseRowTokens
  )
  if (!summary || modelBreakdown.length === 0 || !resolved.hasCustomPricing) {
    return {
      summary,
      modelBreakdown: resolved.rows,
      hasCustomPricing: resolved.hasCustomPricing
    }
  }
  return {
    summary: {
      ...summary,
      estimatedCostUsd: resolved.estimatedCostUsd,
      hasUnpricedModels: resolved.hasUnpricedModels
    },
    modelBreakdown: resolved.rows,
    hasCustomPricing: true
  }
}

export function resolveOpenCodeUsageCosts(
  summary: OpenCodeUsageSummary | null,
  modelBreakdown: readonly OpenCodeUsageBreakdownRow[],
  entries: readonly CustomModelPricingEntry[] | null | undefined
): {
  summary: (OpenCodeUsageSummary & { hasUnpricedModels: boolean }) | null
  modelBreakdown: ResolvedOpenCodeUsageRow[]
  hasCustomPricing: boolean
} {
  const resolved = resolveRows(
    'opencode',
    modelBreakdown,
    entries,
    (row) => row.key,
    (row) => row.estimatedCostUsd,
    (row) => row.totalTokens,
    openCodeRowTokens,
    (row) => Boolean(row.hasUnpricedModels)
  )
  if (!summary) {
    return { summary: null, modelBreakdown: resolved.rows, hasCustomPricing: false }
  }
  if (modelBreakdown.length === 0) {
    return {
      summary: { ...summary, hasUnpricedModels: summary.hasUnpricedModels ?? false },
      modelBreakdown: resolved.rows,
      hasCustomPricing: false
    }
  }
  return {
    summary: {
      ...summary,
      estimatedCostUsd: resolved.hasCustomPricing
        ? resolved.estimatedCostUsd
        : summary.estimatedCostUsd,
      hasUnpricedModels: resolved.hasCustomPricing
        ? resolved.hasUnpricedModels
        : Boolean(summary.hasUnpricedModels || resolved.hasUnpricedModels)
    },
    modelBreakdown: resolved.rows,
    hasCustomPricing: resolved.hasCustomPricing
  }
}

export function resolveMuseUsageCosts(
  summary: MuseUsageSummary | null,
  modelBreakdown: readonly MuseUsageBreakdownRow[],
  entries: readonly CustomModelPricingEntry[] | null | undefined
): {
  summary:
    | (MuseUsageSummary & { estimatedCostUsd: number | null; hasUnpricedModels: boolean })
    | null
  modelBreakdown: ResolvedMuseUsageRow[]
  hasCustomPricing: boolean
} {
  const resolved = resolveRows(
    'muse',
    modelBreakdown,
    entries,
    (row) => row.key,
    () => null,
    (row) => row.totalTokens,
    codexOrMuseRowTokens
  )
  if (!summary) {
    return { summary: null, modelBreakdown: resolved.rows, hasCustomPricing: false }
  }
  return {
    summary: {
      ...summary,
      estimatedCostUsd: resolved.hasCustomPricing ? resolved.estimatedCostUsd : null,
      hasUnpricedModels: resolved.hasUnpricedModels
    },
    modelBreakdown: resolved.rows,
    hasCustomPricing: resolved.hasCustomPricing
  }
}
