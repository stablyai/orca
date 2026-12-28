import * as z from 'zod'
import {
  contextTokensFromUsage,
  type AgentSessionContextUsage
} from '../../agent-session/conversation-context/agent-session-context-usage'

/** A bare number is the pre-percent format: a token cap alone, 0 meaning off. */
export type NativeChatAutoCompactPolicyValue =
  | number
  | { off: true }
  | { percent: number | null; maxTokens: number | null }

export type NativeChatAutoCompactThresholds = Record<string, NativeChatAutoCompactPolicyValue>

export type NativeChatAutoCompactSettings = {
  /** Per-provider auto `/compact` policy after a turn; an absent provider uses the default. */
  nativeChatAutoCompactThresholds?: NativeChatAutoCompactThresholds
}

export type NativeChatAutoCompactPolicy = {
  percent: number | null
  maxTokens: number | null
  source: 'default' | 'custom'
}

export const NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS = 10_000_000
// Half the window keeps attention sharp; 200k is where long-context pricing tiers begin.
export const NATIVE_CHAT_AUTO_COMPACT_DEFAULT_PERCENT = 50
export const NATIVE_CHAT_AUTO_COMPACT_DEFAULT_MAX_TOKENS = 200_000
/** Agents compacted by size out of the box; every other agent is off until set. */
export const NATIVE_CHAT_AUTO_COMPACT_DEFAULT_ON: readonly string[] = ['claude', 'codex', 'pi']
// Some Grok builds don't report the live context, and grok-context-usage.ts then stands in billed
// usage summed over server-side tool loops, which overstates it; a size trigger would misfire.
const UNSUPPORTED: readonly string[] = ['grok']

/** Whether size-based auto-compaction can be set for `provider` at all. */
export const nativeChatAutoCompactSupported = (provider: string) => !UNSUPPORTED.includes(provider)
const defaultOn = (provider: string) => NATIVE_CHAT_AUTO_COMPACT_DEFAULT_ON.includes(provider)

const Percent = () => z.number().int().min(1).max(100)
const Tokens = () => z.number().int().min(1).max(NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS)

export const nativeChatAutoCompactThresholdsSchema = () =>
  z.record(
    z.string().min(1).max(64),
    z.union([
      z.number().int().min(0).max(NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS),
      z.object({ off: z.literal(true) }).strict(),
      z.object({ percent: Percent().nullable(), maxTokens: Tokens().nullable() }).strict()
    ])
  )

/** Current context token count from any usage shape, or null when unknown/unusable. */
export function contextUsageUsedTokens(
  usage: AgentSessionContextUsage | null | undefined
): number | null {
  const used = usage?.used
  if (!used || used.kind === 'unknown') {
    return null
  }
  if (used.kind === 'report') {
    return Number.isFinite(used.usedTokens) && used.usedTokens >= 0 ? used.usedTokens : null
  }
  if (used.kind === 'estimate') {
    const tokens = contextTokensFromUsage(used.usage)
    return Number.isFinite(tokens) && tokens >= 0 ? tokens : null
  }
  const windowTokens = contextUsageWindowTokens(usage)
  if (windowTokens !== null && Number.isFinite(used.percentage) && used.percentage >= 0) {
    return Math.round((used.percentage / 100) * windowTokens)
  }
  return null
}

function contextUsageWindowTokens(usage: AgentSessionContextUsage | null | undefined) {
  const tokens = usage?.used?.kind === 'report' ? usage.used.windowTokens : usage?.window?.tokens
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0 ? tokens : null
}

export const NATIVE_CHAT_AUTO_COMPACT_PERCENT_CHOICES: readonly number[] = [
  30, 40, 50, 60, 70, 80, 90
]

export const NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES: readonly number[] = [
  80_000, 100_000, 120_000, 150_000, 180_000, 200_000, 250_000, 300_000, 400_000, 500_000, 1_000_000
]

const validPercent = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100 ? value : null
const validTokens = (value: unknown): number | null =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS
    ? Math.round(value)
    : null

/** `provider`'s policy, or null when off; persisted settings are untrusted, so junk reads as off. */
export function nativeChatAutoCompactPolicy(
  settings: { readonly nativeChatAutoCompactThresholds?: unknown } | null | undefined,
  provider: string
): NativeChatAutoCompactPolicy | null {
  if (!nativeChatAutoCompactSupported(provider)) {
    return null
  }
  const map = settings?.nativeChatAutoCompactThresholds
  const entries = map && typeof map === 'object' && !Array.isArray(map) ? Object.entries(map) : []
  const entry = entries.find(([key]) => key === provider)
  if (!entry) {
    return defaultOn(provider)
      ? {
          percent: NATIVE_CHAT_AUTO_COMPACT_DEFAULT_PERCENT,
          maxTokens: NATIVE_CHAT_AUTO_COMPACT_DEFAULT_MAX_TOKENS,
          source: 'default'
        }
      : null
  }
  const value: unknown = entry[1]
  if (typeof value === 'number') {
    const maxTokens = validTokens(value)
    return maxTokens === null ? null : { percent: null, maxTokens, source: 'custom' }
  }
  if (!value || typeof value !== 'object' || 'off' in value) {
    return null
  }
  const percent = validPercent('percent' in value ? value.percent : null)
  const maxTokens = validTokens('maxTokens' in value ? value.maxTokens : null)
  if (percent === null && maxTokens === null) {
    return null
  }
  const source = defaultOn(provider) && isDefaultPolicy(percent, maxTokens) ? 'default' : 'custom'
  return { percent, maxTokens, source }
}

// Picking the default values is the default, so it keeps deferring to Claude's own off switch.
const isDefaultPolicy = (percent: number | null, maxTokens: number | null) =>
  percent === NATIVE_CHAT_AUTO_COMPACT_DEFAULT_PERCENT &&
  maxTokens === NATIVE_CHAT_AUTO_COMPACT_DEFAULT_MAX_TOKENS

/** One context reading against a policy, in tokens or, when only a share is known, percent. */
export type NativeChatAutoCompactReading = {
  used: number
  threshold: number
  unit: 'tokens' | 'percent'
  capturedAt: number
}

/** Never guesses a window: no usable numbers means no reading, so nothing triggers. */
export function nativeChatAutoCompactReading(
  policy: Pick<NativeChatAutoCompactPolicy, 'percent' | 'maxTokens'>,
  usage: AgentSessionContextUsage | null | undefined
): NativeChatAutoCompactReading | null {
  const used = usage?.used
  if (!used || used.kind === 'unknown') {
    return null
  }
  const usedTokens = contextUsageUsedTokens(usage)
  if (usedTokens !== null) {
    const windowTokens = contextUsageWindowTokens(usage)
    const limits = [
      policy.maxTokens,
      policy.percent !== null && windowTokens !== null
        ? Math.round((policy.percent / 100) * windowTokens)
        : null
    ].filter((limit): limit is number => limit !== null)
    return limits.length
      ? {
          used: usedTokens,
          threshold: Math.min(...limits),
          unit: 'tokens',
          capturedAt: used.capturedAt
        }
      : null
  }
  if (used.kind === 'percentage' && policy.percent !== null && Number.isFinite(used.percentage)) {
    return {
      used: used.percentage,
      threshold: policy.percent,
      unit: 'percent',
      capturedAt: used.capturedAt
    }
  }
  return null
}

export function updateNativeChatAutoCompactPolicy(
  current: NativeChatAutoCompactThresholds | undefined,
  provider: string,
  next: { percent: number | null; maxTokens: number | null }
): NativeChatAutoCompactThresholds {
  const percent = validPercent(next.percent)
  const maxTokens = validTokens(next.maxTokens)
  const rest = Object.fromEntries(Object.entries(current ?? {}).filter(([key]) => key !== provider))
  const off = percent === null && maxTokens === null
  // Only a choice that differs from the agent's own default is stored.
  if (defaultOn(provider) ? isDefaultPolicy(percent, maxTokens) : off) {
    return rest
  }
  return { ...rest, [provider]: off ? { off: true } : { percent, maxTokens } }
}
