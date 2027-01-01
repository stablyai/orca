import type { AgentSessionBillingKind } from '../agent-session/conversation-context/agent-session-context-usage'
import {
  BUILTIN_SWITCH_MODEL_PRICING,
  type ModelSwitchTierPricing
} from './model-switch-pricing-table'

export type { ModelSwitchTierPricing } from './model-switch-pricing-table'

const EXPENSIVE_SWITCH_MIN_USD = 1
const COST_JUMP_MIN_USD = 0.5
const COST_JUMP_MULTIPLIER = 2

const API_KEY_PROVIDER_PREFIXES = new Set([
  'openai',
  'anthropic',
  'openrouter',
  'google',
  'gemini',
  'xai',
  'deepseek',
  'mistral',
  'bedrock',
  'amazon-bedrock',
  'vertex',
  'google-vertex',
  'azure',
  'together',
  'fireworks',
  'groq',
  'perplexity',
  'cohere'
])

const SUBSCRIPTION_PROVIDER_PREFIXES = new Set([
  'opencode-go',
  'github-copilot',
  'copilot',
  'chatgpt',
  'cursor',
  'windsurf'
])

const REASONING_SUFFIXES = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'auto',
  'none'
]
const DATED_SUFFIX = /-\d{4}-\d{2}-\d{2}$/
const CLAUDE_FAMILIES = 'fable|mythos|opus|sonnet|haiku'
const CLAUDE_FAMILY_FIRST = new RegExp(
  `(?:^|[^a-z])(?<family>${CLAUDE_FAMILIES})-(?<major>\\d{1,2})(?:-(?<minor>\\d{1,2})(?![0-9a-z]))?(?![0-9])`
)

function stripProviderSegments(modelId: string): { prefix: string | null; bare: string } {
  const trimmed = modelId.trim()
  const slashIndex = trimmed.indexOf('/')
  if (slashIndex <= 0) {
    return { prefix: null, bare: trimmed }
  }
  const lastSlash = trimmed.lastIndexOf('/')
  return {
    prefix: trimmed.slice(0, slashIndex).toLowerCase(),
    bare: trimmed.slice(lastSlash + 1)
  }
}

function stripReasoningSuffixes(raw: string): string {
  let current = raw.toLowerCase().trim()
  const parenMatch = /^(.*)\(([^()]*)\)$/.exec(current)
  if (parenMatch && REASONING_SUFFIXES.includes(parenMatch[2].trim())) {
    current = parenMatch[1].trim()
  }
  const colonIdx = current.indexOf(':')
  if (colonIdx > 0 && REASONING_SUFFIXES.includes(current.slice(colonIdx + 1).trim())) {
    current = current.slice(0, colonIdx).trim()
  }
  for (let index = 0; index < 3; index++) {
    const suffix = REASONING_SUFFIXES.find((tier) => current.endsWith(`-${tier}`))
    if (!suffix) {
      break
    }
    current = current.slice(0, -suffix.length - 1)
  }
  return current.replace(DATED_SUFFIX, '')
}

export function normalizeModelKeyForSwitchCost(modelId: string | null | undefined): string | null {
  if (!modelId) {
    return null
  }
  const { bare } = stripProviderSegments(modelId)
  const normalized = stripReasoningSuffixes(bare)
  if (!normalized) {
    return null
  }
  if (Object.hasOwn(BUILTIN_SWITCH_MODEL_PRICING, normalized)) {
    return normalized
  }
  const claudeMatch = CLAUDE_FAMILY_FIRST.exec(normalized.replace(/\./g, '-'))?.groups
  if (claudeMatch) {
    const family = claudeMatch.family === 'mythos' ? 'fable' : claudeMatch.family
    const key =
      claudeMatch.minor === undefined || claudeMatch.minor === '0'
        ? `claude-${family}-${claudeMatch.major}`
        : `claude-${family}-${claudeMatch.major}-${claudeMatch.minor}`
    if (Object.hasOwn(BUILTIN_SWITCH_MODEL_PRICING, key)) {
      return key
    }
  }
  return normalized === 'gpt-5.6' ? 'gpt-5.6-sol' : null
}

export function inferModelBillingKind(
  modelId: string | null | undefined,
  reportedCostUsd?: number | null
): AgentSessionBillingKind {
  if (
    typeof reportedCostUsd === 'number' &&
    Number.isFinite(reportedCostUsd) &&
    reportedCostUsd > 0
  ) {
    return 'api_key'
  }
  if (modelId) {
    const { prefix, bare } = stripProviderSegments(modelId)
    const bareLower = bare.toLowerCase()
    if (bareLower.endsWith('-free') || (prefix === 'opencode' && bareLower.includes('free'))) {
      return 'subscription'
    }
    if (prefix && SUBSCRIPTION_PROVIDER_PREFIXES.has(prefix)) {
      return 'subscription'
    }
    if (prefix && API_KEY_PROVIDER_PREFIXES.has(prefix)) {
      return 'api_key'
    }
  }
  return reportedCostUsd === 0 ? 'subscription' : 'unknown'
}

export type ModelSwitchCostEstimate = {
  promptTokens: number
  fromModelId: string | null
  targetModelId: string
  normalizedTargetKey: string | null
  billingKind: AgentSessionBillingKind
  pricingKnown: boolean
  exceedsLongContextTier: boolean
  longContextThresholdTokens: number | null
  activeInputRatePerMillionUsd: number | null
  activeCacheWriteMinPerMillionUsd: number | null
  activeCacheWriteMaxPerMillionUsd: number | null
  coldCacheMinUsd: number | null
  coldCacheMaxUsd: number | null
  rateMultiplierVsCurrent: number | null
  shouldWarn: boolean
  warningKey: string | null
}

function activeTierRates(pricing: ModelSwitchTierPricing, promptTokens: number) {
  const threshold = pricing.longContextThresholdTokens ?? null
  const exceeds =
    threshold !== null && pricing.longContext !== undefined && promptTokens > threshold
  const tier = exceeds && pricing.longContext ? pricing.longContext : pricing
  const inputRate = tier.inputPerMillionUsd
  const cacheWriteMin = tier.cacheWritePerMillionUsd ?? inputRate
  const cacheWriteMax = Math.max(tier.cacheWriteMaxPerMillionUsd ?? cacheWriteMin, cacheWriteMin)
  return {
    exceedsLongContextTier: exceeds,
    thresholdTokens: threshold,
    inputRate,
    cacheWriteMin,
    cacheWriteMax
  }
}

export function estimateModelSwitchCost(input: {
  promptTokens: number | null | undefined
  fromModelId?: string | null
  targetModelId: string
  billingKind?: AgentSessionBillingKind | null
}): ModelSwitchCostEstimate {
  const promptTokens =
    typeof input.promptTokens === 'number' &&
    Number.isFinite(input.promptTokens) &&
    input.promptTokens > 0
      ? Math.round(input.promptTokens)
      : 0
  const fromModelId = input.fromModelId?.trim() || null
  const targetModelId = input.targetModelId.trim()
  const normalizedTargetKey = normalizeModelKeyForSwitchCost(targetModelId)
  const normalizedFromKey = normalizeModelKeyForSwitchCost(fromModelId)
  const inferredBilling = inferModelBillingKind(targetModelId)
  const billingKind: AgentSessionBillingKind =
    inferredBilling !== 'unknown' ? inferredBilling : (input.billingKind ?? 'unknown')

  const targetPricing = normalizedTargetKey
    ? BUILTIN_SWITCH_MODEL_PRICING[normalizedTargetKey]
    : null
  if (!targetPricing) {
    return {
      promptTokens,
      fromModelId,
      targetModelId,
      normalizedTargetKey,
      billingKind,
      pricingKnown: false,
      exceedsLongContextTier: false,
      longContextThresholdTokens: null,
      activeInputRatePerMillionUsd: null,
      activeCacheWriteMinPerMillionUsd: null,
      activeCacheWriteMaxPerMillionUsd: null,
      coldCacheMinUsd: null,
      coldCacheMaxUsd: null,
      rateMultiplierVsCurrent: null,
      shouldWarn: false,
      warningKey: null
    }
  }

  const tier = activeTierRates(targetPricing, promptTokens)
  const coldCacheMinUsd = (promptTokens * tier.cacheWriteMin) / 1_000_000
  const coldCacheMaxUsd = (promptTokens * tier.cacheWriteMax) / 1_000_000
  const fromPricing = normalizedFromKey ? BUILTIN_SWITCH_MODEL_PRICING[normalizedFromKey] : null
  const fromRate = fromPricing ? activeTierRates(fromPricing, promptTokens).inputRate : 0
  const rateMultiplierVsCurrent = fromRate > 0 ? tier.inputRate / fromRate : null

  const isSameModel =
    fromModelId !== null &&
    (fromModelId.toLowerCase() === targetModelId.toLowerCase() ||
      (normalizedFromKey !== null && normalizedFromKey === normalizedTargetKey))
  const expensiveSwitch =
    coldCacheMaxUsd >= EXPENSIVE_SWITCH_MIN_USD ||
    (rateMultiplierVsCurrent !== null &&
      rateMultiplierVsCurrent >= COST_JUMP_MULTIPLIER &&
      coldCacheMaxUsd >= COST_JUMP_MIN_USD)
  const shouldWarn =
    !isSameModel &&
    promptTokens > 0 &&
    billingKind !== 'subscription' &&
    (tier.exceedsLongContextTier || expensiveSwitch)

  return {
    promptTokens,
    fromModelId,
    targetModelId,
    normalizedTargetKey,
    billingKind,
    pricingKnown: true,
    exceedsLongContextTier: tier.exceedsLongContextTier,
    longContextThresholdTokens: tier.thresholdTokens,
    activeInputRatePerMillionUsd: tier.inputRate,
    activeCacheWriteMinPerMillionUsd: tier.cacheWriteMin,
    activeCacheWriteMaxPerMillionUsd: tier.cacheWriteMax,
    coldCacheMinUsd,
    coldCacheMaxUsd,
    rateMultiplierVsCurrent,
    shouldWarn,
    warningKey: shouldWarn
      ? `${normalizedTargetKey ?? targetModelId.toLowerCase()}:${tier.exceedsLongContextTier ? 'tier' : 'expensive'}`
      : null
  }
}

export function formatSwitchCostUsd(value: number): string {
  if (value === 0) {
    return '$0.00'
  }
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}

export function formatColdCacheEstimateRange(minUsd: number, maxUsd: number): string {
  const minText = formatSwitchCostUsd(minUsd)
  const maxText = formatSwitchCostUsd(maxUsd)
  return minText === maxText ? `~${minText}` : `~${minText}–${maxText}`
}

export function modelPickerCostFlag(input: {
  promptTokens: number | null | undefined
  fromModelId?: string | null
  targetModelId: string
  billingKind?: AgentSessionBillingKind | null
}): { label: string; tone: 'warning' | 'muted' } | null {
  const estimate = estimateModelSwitchCost(input)
  if (
    !estimate.pricingKnown ||
    estimate.promptTokens <= 0 ||
    estimate.billingKind === 'subscription'
  ) {
    return null
  }
  if (estimate.exceedsLongContextTier && estimate.longContextThresholdTokens !== null) {
    const thresholdK = Math.round(estimate.longContextThresholdTokens / 1_000)
    const costRange =
      estimate.coldCacheMinUsd !== null && estimate.coldCacheMaxUsd !== null
        ? ` · ${formatColdCacheEstimateRange(estimate.coldCacheMinUsd, estimate.coldCacheMaxUsd)}`
        : ''
    return { label: `>${thresholdK}k tier${costRange}`, tone: 'warning' }
  }
  if (
    estimate.shouldWarn &&
    estimate.coldCacheMinUsd !== null &&
    estimate.coldCacheMaxUsd !== null
  ) {
    return {
      label: `${formatColdCacheEstimateRange(estimate.coldCacheMinUsd, estimate.coldCacheMaxUsd)} cold cache`,
      tone: 'warning'
    }
  }
  return null
}
