import type { UsageReadingsSnapshot } from '../../agent-usage/rate-limits/usage-readings-types'
import type {
  AntigravityAccountRenameResult,
  AntigravityAccountSelectResult,
  AntigravityAccountState
} from '../../agent-accounts/antigravity/antigravity-account-types'
import type { AntigravityChatAuthConfig } from '../../agent-accounts/antigravity/antigravity-chat-auth-config'
import type {
  ClaudeAccountSelectResult,
  ClaudeHostRunningSessionsMove,
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountsState
} from '../../agent-accounts/managed-account-types'
import type {
  CodexRateLimitResetOutcome,
  RateLimitState
} from '../../agent-usage/rate-limits/rate-limit-types'
import type {
  AntigravityChatApiKeyStatus,
  AntigravityChatAuthDetection
} from './antigravity-accounts-params'

/** What a host's account list holds; a paired reader still allows for an older host's. */
type AccountsSnapshot = {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  opencode?: ManagedDataAccountsState
  devin?: ManagedDataAccountsState
  rateLimits: RateLimitState
}

export type AccountRpcResults = {
  'accounts.antigravityChatApiKeyClear': AntigravityChatApiKeyStatus
  'accounts.antigravityChatApiKeySave': AntigravityChatApiKeyStatus
  'accounts.antigravityChatApiKeyStatus': AntigravityChatApiKeyStatus
  'accounts.antigravityChatAuthApply': AntigravityChatAuthConfig | null
  'accounts.antigravityChatAuthDetect': AntigravityChatAuthDetection
  'accounts.antigravityChatAuthGet': AntigravityChatAuthConfig | null
  'accounts.antigravityMoveUnheldTerminals': ClaudeHostRunningSessionsMove | undefined
  'accounts.antigravityRename': AntigravityAccountRenameResult
  'accounts.antigravityReorder': AntigravityAccountState
  'accounts.antigravitySelect': AntigravityAccountSelectResult
  'accounts.consumeCodexResetCredit': {
    outcome?: CodexRateLimitResetOutcome
    status?: 'rejectedBeforeProvider'
  }
  'accounts.usageHistory': UsageReadingsSnapshot
  'accounts.list': AccountsSnapshot
  'accounts.listData': Pick<AccountsSnapshot, 'opencode' | 'devin'>
  'accounts.removeClaude': ClaudeRateLimitAccountsState
  'accounts.removeCodex': CodexRateLimitAccountsState
  'accounts.removeData': ManagedDataAccountsState
  'accounts.selectClaude': ClaudeAccountSelectResult
  'accounts.selectCodex': CodexRateLimitAccountsState
  'accounts.selectCodexForTarget': CodexRateLimitAccountsState
  'accounts.selectData': ManagedDataAccountsState
}
