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

export type StatusBarUsageDisplay = 'bar-and-menu' | 'menu-only' | 'hidden'

export function isStatusBarUsageProvider(value: string): value is StatusBarUsageProvider {
  return STATUS_BAR_USAGE_PROVIDERS.has(value)
}

export function normalizeStatusBarMenuOnlyUsage(value: unknown): StatusBarUsageProvider[] {
  return Array.isArray(value)
    ? [
        ...new Set(
          value.filter(
            (item): item is StatusBarUsageProvider =>
              typeof item === 'string' && isStatusBarUsageProvider(item)
          )
        )
      ]
    : []
}
