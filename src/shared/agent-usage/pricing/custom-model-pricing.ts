import type {
  ClaudeUsageBreakdownRow,
  ClaudeUsageSummary
} from '../analytics/claude-usage-types'
import type {
  CodexUsageBreakdownRow,
  CodexUsageSummary
} from '../analytics/codex-usage-types'
import type {
  MuseUsageBreakdownRow,
  MuseUsageSummary
} from '../analytics/muse-usage-types'
import type {
  OpenCodeUsageBreakdownRow,
  OpenCodeUsageSummary
} from '../analytics/opencode-usage-types'

export const USAGE_ANALYTICS_PROVIDERS = ['claude', 'codex', 'opencode', 'muse'] as const
export type UsageAnalyticsProvider = (typeof USAGE_ANALYTICS_PROVIDERS)[number]

export const CUSTOM_MODEL_PRICING_PROVIDERS = ['all', ...USAGE_ANALYTICS_PROVIDERS] as const
export type CustomModelPricingProvider = (typeof CUSTOM_MODEL_PRICING_PROVIDERS)[number]

export const MAX_CUSTOM_MODEL_PRICING_ENTRIES = 200
export const MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH = 256
export const MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD = 1_000_000

export type CustomModelPricingEntry = {
  /** Exact model identifier reported in usage records. */
  modelId: string
  /** Provider scope; a specific provider takes precedence over 'all'. */
  provider: CustomModelPricingProvider
  /** Optional route/endpoint prefix (e.g. 'openrouter') matching '<endpoint>/<modelId>'. */
  endpoint?: string
  /** Estimated USD per 1M input tokens (>= 0). */
  inputPerMillionUsd: number
  /** Estimated USD per 1M output tokens (>= 0). */
  outputPerMillionUsd: number
  /** Optional estimated USD per 1M cache-read tokens (>= 0). Defaults to input rate when omitted. */
  cacheReadPerMillionUsd?: number
  /** Optional estimated USD per 1M cache-write tokens (>= 0). Defaults to input rate when omitted. */
  cacheWritePerMillionUsd?: number
}

export type CustomModelPricingSettings = {
  /** User-configured USD per-1M-token rates for Stats & Usage cost estimates. */
  customModelPricing?: CustomModelPricingEntry[]
}

export type ModelPricingSource = 'custom' | 'builtin' | 'unpriced'

export type ResolvedModelPricing = {
  estimatedCostUsd: number | null
  pricingSource: ModelPricingSource
  matchedEntry: CustomModelPricingEntry | null
  /** True when cost is 0 because of an explicit user-configured $0 rate rather than missing pricing. */
  isExplicitZeroRate: boolean
}

const VALID_PROVIDERS: ReadonlySet<string> = new Set(CUSTOM_MODEL_PRICING_PROVIDERS)
const UNIDENTIFIED_MODEL_KEYS: ReadonlySet<string> = new Set(['unknown', 'unknown model'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH) {
    return null
  }
  return trimmed
}

export function normalizePricingEndpoint(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed || trimmed.length > MAX_CUSTOM_MODEL_IDENTIFIER_LENGTH) {
    return undefined
  }
  return trimmed
}

function normalizeRequiredRate(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  if (value < 0 || value > MAX_CUSTOM_MODEL_RATE_PER_MILLION_USD) {
    return null
  }
  return value === 0 ? 0 : value
}

function normalizeOptionalRate(value: unknown): number | undefined | null {
  if (value === undefined || value === null) {
    return undefined
  }
  return normalizeRequiredRate(value)
}

export function isCustomModelPricingProvider(value: unknown): value is CustomModelPricingProvider {
  return typeof value === 'string' && VALID_PROVIDERS.has(value)
}

export function customModelPricingEntryKey(
  entry: Pick<CustomModelPricingEntry, 'provider' | 'endpoint' | 'modelId'>
): string {
  const endpoint = normalizePricingEndpoint(entry.endpoint)?.toLowerCase() ?? ''
  return `${entry.provider}\0${endpoint}\0${entry.modelId.trim().toLowerCase()}`
}

export function normalizeCustomModelPricingEntry(value: unknown): CustomModelPricingEntry | null {
  if (!isRecord(value)) {
    return null
  }
  const modelId = normalizeIdentifier(value.modelId)
  if (!modelId) {
    return null
  }
  const provider: CustomModelPricingProvider = isCustomModelPricingProvider(value.provider)
    ? value.provider
    : 'all'
  const inputPerMillionUsd = normalizeRequiredRate(value.inputPerMillionUsd)
  const outputPerMillionUsd = normalizeRequiredRate(value.outputPerMillionUsd)
  if (inputPerMillionUsd === null || outputPerMillionUsd === null) {
    return null
  }
  const cacheReadPerMillionUsd = normalizeOptionalRate(value.cacheReadPerMillionUsd)
  const cacheWritePerMillionUsd = normalizeOptionalRate(value.cacheWritePerMillionUsd)
  if (cacheReadPerMillionUsd === null || cacheWritePerMillionUsd === null) {
    return null
  }
  const endpoint = normalizePricingEndpoint(value.endpoint)
  return {
    modelId,
    provider,
    ...(endpoint ? { endpoint } : {}),
    inputPerMillionUsd,
    outputPerMillionUsd,
    ...(cacheReadPerMillionUsd !== undefined ? { cacheReadPerMillionUsd } : {}),
    ...(cacheWritePerMillionUsd !== undefined ? { cacheWritePerMillionUsd } : {})
  }
}

export function normalizeCustomModelPricingEntries(value: unknown): CustomModelPricingEntry[] {
  if (!Array.isArray(value)) {
    return []
  }
  const byKey = new Map<string, CustomModelPricingEntry>()
  const inspected = Math.min(value.length, MAX_CUSTOM_MODEL_PRICING_ENTRIES * 2)
  for (let index = 0; index < inspected; index++) {
    const entry = normalizeCustomModelPricingEntry(value[index])
    if (!entry) {
      continue
    }
    const key = customModelPricingEntryKey(entry)
    if (!byKey.has(key) && byKey.size >= MAX_CUSTOM_MODEL_PRICING_ENTRIES) {
      continue
    }
    byKey.set(key, entry)
  }
  return [...byKey.values()].sort((left, right) => {
    const modelOrder = left.modelId.localeCompare(right.modelId)
    if (modelOrder !== 0) {
      return modelOrder
    }
    const providerOrder = left.provider.localeCompare(right.provider)
    if (providerOrder !== 0) {
      return providerOrder
    }
    return (left.endpoint ?? '').localeCompare(right.endpoint ?? '')
  })
}

export function upsertCustomModelPricingEntry(
  current: readonly CustomModelPricingEntry[] | null | undefined,
  next: CustomModelPricingEntry,
  replacingKey?: string | null
): CustomModelPricingEntry[] {
  const normalizedNext = normalizeCustomModelPricingEntry(next)
  if (!normalizedNext) {
    return normalizeCustomModelPricingEntries(current ?? [])
  }
  const filtered = normalizeCustomModelPricingEntries(current ?? []).filter((entry) => {
    const key = customModelPricingEntryKey(entry)
    return key !== replacingKey && key !== customModelPricingEntryKey(normalizedNext)
  })
  return normalizeCustomModelPricingEntries([...filtered, normalizedNext])
}

export function removeCustomModelPricingEntry(
  current: readonly CustomModelPricingEntry[] | null | undefined,
  entryKey: string
): CustomModelPricingEntry[] {
  return normalizeCustomModelPricingEntries(current ?? []).filter(
    (entry) => customModelPricingEntryKey(entry) !== entryKey
  )
}

function matchEntryScore(
  entry: CustomModelPricingEntry,
  provider: UsageAnalyticsProvider,
  modelId: string
): number {
  if (entry.provider !== provider && entry.provider !== 'all') {
    return 0
  }
  const providerScore = entry.provider === provider ? 20 : 10
  const modelLower = modelId.toLowerCase()
  const entryModelLower = entry.modelId.toLowerCase()

  if (entry.endpoint) {
    const prefix = `${entry.endpoint}/`
    const prefixLower = prefix.toLowerCase()
    if (!modelLower.startsWith(prefixLower)) {
      return 0
    }
    const remainder = modelId.slice(prefix.length)
    if (remainder.toLowerCase() !== entryModelLower) {
      return 0
    }
    const exactCase = modelId.startsWith(prefix) && remainder === entry.modelId ? 1 : 0
    return providerScore + 8 + exactCase
  }

  if (modelLower !== entryModelLower) {
    return 0
  }
  const exactCase = modelId === entry.modelId ? 1 : 0
  return providerScore + 4 + exactCase
}

export function matchCustomModelPricing(
  entries: readonly CustomModelPricingEntry[] | null | undefined,
  provider: UsageAnalyticsProvider,
  modelId: string | null | undefined
): CustomModelPricingEntry | null {
  if (!entries || entries.length === 0 || !modelId) {
    return null
  }
  const trimmed = modelId.trim()
  if (!trimmed || UNIDENTIFIED_MODEL_KEYS.has(trimmed.toLowerCase())) {
    return null
  }
  let best: CustomModelPricingEntry | null = null
  let bestScore = 0
  for (const entry of entries) {
    const score = matchEntryScore(entry, provider, trimmed)
    if (score > bestScore) {
      best = entry
      bestScore = score
    }
  }
  return best
}

export function isExplicitZeroPricing(entry: CustomModelPricingEntry): boolean {
  const cacheRead = entry.cacheReadPerMillionUsd ?? entry.inputPerMillionUsd
  const cacheWrite = entry.cacheWritePerMillionUsd ?? entry.inputPerMillionUsd
  return (
    entry.inputPerMillionUsd === 0 &&
    entry.outputPerMillionUsd === 0 &&
    cacheRead === 0 &&
    cacheWrite === 0
  )
}

export type CustomPricingTokenBuckets = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

function clampNonNegative(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export function calculateCustomModelCostUsd(
  tokens: CustomPricingTokenBuckets,
  entry: CustomModelPricingEntry
): number {
  const inputTokens = clampNonNegative(tokens.inputTokens)
  const outputTokens = clampNonNegative(tokens.outputTokens)
  const cacheReadTokens = clampNonNegative(tokens.cacheReadTokens)
  const cacheWriteTokens = clampNonNegative(tokens.cacheWriteTokens)
  const cacheReadRate = entry.cacheReadPerMillionUsd ?? entry.inputPerMillionUsd
  const cacheWriteRate = entry.cacheWritePerMillionUsd ?? entry.inputPerMillionUsd
  const total =
    (inputTokens * entry.inputPerMillionUsd +
      outputTokens * entry.outputPerMillionUsd +
      cacheReadTokens * cacheReadRate +
      cacheWriteTokens * cacheWriteRate) /
    1_000_000
  return total === 0 ? 0 : total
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
  getTokenBuckets: (row: Row) => CustomPricingTokenBuckets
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
    openCodeRowTokens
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
      hasUnpricedModels: resolved.hasUnpricedModels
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
  summary: (MuseUsageSummary & { estimatedCostUsd: number | null; hasUnpricedModels: boolean }) | null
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
