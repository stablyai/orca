import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { isPlainRecord } from '../validation/plain-record'
import * as G from '../validation/settings-object-guards'

export type StatusBarUsageProvider = ProviderRateLimits['provider']

export const STATUS_BAR_USAGE_PROVIDERS: ReadonlySet<string> = new Set<StatusBarUsageProvider>([
  'claude',
  'codex',
  'gemini',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'antigravity',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'mistral-vibe',
  'perplexity'
])

/** User-defined footer usage text. Empty `template` means Orca's built-in rendering. */
export type StatusBarUsageFormat = {
  template: string
  /** Per-provider templates that win over `template`; absent providers fall back to it. */
  byProvider?: Partial<Record<StatusBarUsageProvider, string>>
}

export const DEFAULT_STATUS_BAR_USAGE_FORMAT: StatusBarUsageFormat = { template: '' }

function isStatusBarUsageProvider(value: string): value is StatusBarUsageProvider {
  return STATUS_BAR_USAGE_PROVIDERS.has(value)
}

/** Coerces persisted/RPC input into a valid format while keeping safe future provider entries. */
export function normalizeStatusBarUsageFormat(value: unknown): StatusBarUsageFormat {
  if (!isPlainRecord(value)) {
    return { ...DEFAULT_STATUS_BAR_USAGE_FORMAT }
  }
  const template = typeof value.template === 'string' ? value.template : ''
  const byProvider: Partial<Record<StatusBarUsageProvider, string>> = {}
  if (isPlainRecord(value.byProvider)) {
    for (const [provider, override] of Object.entries(value.byProvider)) {
      if (isStatusBarUsageProvider(provider)) {
        if (typeof override === 'string') {
          byProvider[provider] = override
        }
      } else if (!G.isReservedPrototypeKey(provider) && override !== undefined) {
        const cleaned = G.stripReservedDeep(override)
        if (cleaned !== G.DROP_RESERVED) {
          Reflect.set(byProvider, provider, cleaned)
        }
      }
    }
  }
  return Object.keys(byProvider).length > 0 ? { template, byProvider } : { template }
}

/** The template to render for `provider`, or null when the built-in rendering should be used. */
export function resolveStatusBarUsageTemplate(
  format: StatusBarUsageFormat | null | undefined,
  provider: StatusBarUsageProvider
): string | null {
  if (!format) {
    return null
  }
  const override = format.byProvider?.[provider]
  if (override && override.trim()) {
    return override
  }
  return format.template.trim() ? format.template : null
}
