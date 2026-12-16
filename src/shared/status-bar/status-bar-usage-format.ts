import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'

export type StatusBarUsageProvider = ProviderRateLimits['provider']

const STATUS_BAR_USAGE_PROVIDERS: ReadonlySet<string> = new Set<StatusBarUsageProvider>([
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
  'deepseek'
])

/** User-defined footer usage text. Empty `template` means Orca's built-in rendering. */
export type StatusBarUsageFormat = {
  template: string
  /** Per-provider templates that win over `template`; absent providers fall back to it. */
  byProvider?: Partial<Record<StatusBarUsageProvider, string>>
  /** Opt-in: rendered inside the Claude chip once per saved account that already has a reading. */
  claudeAccounts?: string
}

export const DEFAULT_STATUS_BAR_USAGE_FORMAT: StatusBarUsageFormat = { template: '' }

/** Plain-object guard for persisted JSON. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStatusBarUsageProvider(value: string): value is StatusBarUsageProvider {
  return STATUS_BAR_USAGE_PROVIDERS.has(value)
}

/** Coerces persisted/RPC input into a valid format, dropping unknown providers and non-string overrides. */
export function normalizeStatusBarUsageFormat(value: unknown): StatusBarUsageFormat {
  if (!isRecord(value)) {
    return { ...DEFAULT_STATUS_BAR_USAGE_FORMAT }
  }
  const template = typeof value.template === 'string' ? value.template : ''
  const byProvider: Partial<Record<StatusBarUsageProvider, string>> = {}
  if (isRecord(value.byProvider)) {
    for (const [provider, override] of Object.entries(value.byProvider)) {
      if (isStatusBarUsageProvider(provider) && typeof override === 'string') {
        byProvider[provider] = override
      }
    }
  }
  const claudeAccounts =
    typeof value.claudeAccounts === 'string' && value.claudeAccounts ? value.claudeAccounts : null
  return {
    template,
    ...(Object.keys(byProvider).length > 0 ? { byProvider } : {}),
    ...(claudeAccounts ? { claudeAccounts } : {})
  }
}

/** The per-account Claude template, or null while the user has not opted in. */
export function resolveClaudeAccountsUsageTemplate(
  format: StatusBarUsageFormat | null | undefined
): string | null {
  return format?.claudeAccounts?.trim() ? format.claudeAccounts : null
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
