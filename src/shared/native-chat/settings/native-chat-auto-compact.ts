import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  contextTokensFromUsage,
  type AgentSessionContextUsage
} from '../../agent-session/conversation-context/agent-session-context-usage'

export type NativeChatAutoCompactThresholds = Record<string, number>

export type NativeChatAutoCompactSettings = {
  /** Per-provider context token threshold that triggers automatic `/compact` after a turn completes; 0 or absent disables it. */
  nativeChatAutoCompactThresholds?: NativeChatAutoCompactThresholds
}

export const NATIVE_CHAT_AUTO_COMPACT_OFF = 0
export const NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS = 10_000_000

export const NativeChatAutoCompactThresholdsSchema = lazyZodSchema(() =>
  z.record(
    z.string().min(1).max(64),
    z.number().int().min(0).max(NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS)
  )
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
  if (used.kind === 'percentage') {
    const windowTokens = usage.window?.tokens
    if (
      typeof windowTokens === 'number' &&
      Number.isFinite(windowTokens) &&
      windowTokens > 0 &&
      Number.isFinite(used.percentage) &&
      used.percentage >= 0
    ) {
      return Math.round((used.percentage / 100) * windowTokens)
    }
  }
  return null
}

export const NATIVE_CHAT_AUTO_COMPACT_TOKEN_CHOICES: readonly number[] = [
  NATIVE_CHAT_AUTO_COMPACT_OFF,
  80_000,
  100_000,
  120_000,
  150_000,
  180_000,
  200_000,
  250_000,
  300_000,
  400_000,
  500_000
]

export const DEFAULT_NATIVE_CHAT_AUTO_COMPACT_THRESHOLDS: NativeChatAutoCompactThresholds = {}

/** Configured token threshold for `provider`, or null when off or unusable; persisted settings are untrusted. */
export function nativeChatAutoCompactThresholdTokens(
  settings: { readonly nativeChatAutoCompactThresholds?: unknown } | null | undefined,
  provider: string
): number | null {
  const map = settings?.nativeChatAutoCompactThresholds
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    return null
  }
  const entry = Object.entries(map).find(([key]) => key === provider)
  const value: unknown = entry?.[1]
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= NATIVE_CHAT_AUTO_COMPACT_OFF ||
    value > NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS
  ) {
    return null
  }
  return Math.round(value)
}

export function updateNativeChatAutoCompactThreshold(
  current: NativeChatAutoCompactThresholds | undefined,
  provider: string,
  tokens: number
): NativeChatAutoCompactThresholds {
  const next: NativeChatAutoCompactThresholds = { ...current }
  if (
    !Number.isFinite(tokens) ||
    tokens <= NATIVE_CHAT_AUTO_COMPACT_OFF ||
    tokens > NATIVE_CHAT_AUTO_COMPACT_MAX_TOKENS
  ) {
    delete next[provider]
  } else {
    next[provider] = Math.round(tokens)
  }
  return next
}
