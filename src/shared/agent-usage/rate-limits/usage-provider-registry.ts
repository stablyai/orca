import type { ProviderRateLimits, RateLimitState } from './rate-limit-types'
import type { StatusBarItem } from '../../ui-chrome/ui-chrome-types'

export type UsageProviderKey = {
  [K in keyof RateLimitState]-?: RateLimitState[K] extends ProviderRateLimits | null ? K : never
}[keyof RateLimitState]

// Why a Record: a new provider is a compile error here, not a silent leak of local numbers.
export const USAGE_PROVIDER_IDS: Record<
  UsageProviderKey,
  ProviderRateLimits['provider'] & StatusBarItem
> = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'gemini',
  antigravity: 'antigravity',
  opencodeGo: 'opencode-go',
  kimi: 'kimi',
  minimax: 'minimax',
  grok: 'grok',
  cursor: 'cursor',
  copilot: 'copilot',
  zcode: 'zcode',
  muse: 'muse',
  deepseek: 'deepseek',
  mistralVibe: 'mistral-vibe'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the keys of a Record<UsageProviderKey, …>.
export const USAGE_PROVIDER_KEYS = Object.keys(USAGE_PROVIDER_IDS) as UsageProviderKey[]
