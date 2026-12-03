import type { RateLimitState } from './rate-limit-types'

// Why: single source of the empty shape so a new provider field never forces edits at unrelated call sites.
export function createEmptyRateLimitState(overrides: Partial<RateLimitState> = {}): RateLimitState {
  return {
    claude: null,
    codex: null,
    opencodeGo: null,
    kimi: null,
    kimchi: null,
    minimax: null,
    grok: null,
    antigravity: null,
    cursor: null,
    zcode: null,
    muse: null,
    minimaxCookieConfigured: false,
    minimaxApiKeyConfigured: false,
    opencodeGoApiKeyConfigured: false,
    grokAuthConfigured: false,
    cursorAuthConfigured: false,
    zcodePlanApiKeyConfigured: false,
    claudeTarget: { runtime: 'host', wslDistro: null },
    codexTarget: { runtime: 'host', wslDistro: null },
    antigravityTarget: { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: [],
    antigravityAccounts: [],
    ...overrides
  }
}
