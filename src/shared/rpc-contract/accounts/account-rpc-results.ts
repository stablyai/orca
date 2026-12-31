import type {
  LimitedAgentSwitch,
  SessionMoveReply
} from '../../agent-accounts/usage-limited-switch'
import type {
  AntigravityAccountRenameResult,
  AntigravityAccountSelectResult,
  AntigravityAccountState,
  AntigravityChatSignInStartResult,
  AntigravityChatSignInState
} from '../../agent-accounts/antigravity/antigravity-account-types'
import type { AntigravityChatAuthConfig } from '../../agent-accounts/antigravity/antigravity-chat-auth-config'
import type { HostAccountSignInStatus } from '../../agent-accounts/host-account-sign-in-types'
import type { DeepSeekCredentialsStatus } from '../../agent-accounts/usage-credentials/deepseek-credentials-status'
import type { MiniMaxCredentialsStatus } from '../../agent-accounts/usage-credentials/minimax-credentials-status'
import type { ZcodePlanCredentialsStatus } from '../../agent-accounts/usage-credentials/zcode-plan-sites'
import type {
  ClaudeAccountSelectResult,
  ClaudeAccountSignIn,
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
  muse?: ManagedDataAccountsState
  /** Older hosts leave out the providers added since, which this type does not say. */
  rateLimits: RateLimitState
}

export type AccountRpcResults = {
  'accounts.addCodexFromHome': CodexRateLimitAccountsState
  'accounts.addDataFromHome': ManagedDataAccountsState
  'accounts.antigravityAddCurrent': AntigravityAccountState
  'accounts.antigravityChatApiKeyClear': AntigravityChatApiKeyStatus
  'accounts.antigravityChatApiKeySave': AntigravityChatApiKeyStatus
  'accounts.antigravityChatApiKeyStatus': AntigravityChatApiKeyStatus
  'accounts.antigravityChatAuthApply': AntigravityChatAuthConfig | null
  'accounts.antigravityChatAuthDetect': AntigravityChatAuthDetection
  'accounts.antigravityChatAuthGet': AntigravityChatAuthConfig | null
  'accounts.antigravityChatSignInCancel': AntigravityChatSignInState | null
  'accounts.antigravityChatSignInComplete': AntigravityChatSignInState | null
  'accounts.antigravityChatSignInStart': AntigravityChatSignInStartResult
  'accounts.antigravityList': AntigravityAccountState
  'accounts.antigravityMoveUnheldTerminals': ClaudeHostRunningSessionsMove | undefined
  'accounts.antigravityReadCurrent': AntigravityAccountState
  'accounts.antigravityRemove': AntigravityAccountState
  'accounts.keptChat': KeptChatAccount | null
  'accounts.useAccount': Record<string, never>
  'accounts.antigravityRename': AntigravityAccountRenameResult
  'accounts.antigravityReorder': AntigravityAccountState
  'accounts.antigravitySelect': AntigravityAccountSelectResult
  'accounts.beginClaudeSignIn': ClaudeAccountSignIn
  'accounts.cancelClaudeSignIn': Record<string, never>
  'accounts.consumeCodexResetCredit': {
    outcome?: CodexRateLimitResetOutcome
    status?: 'rejectedBeforeProvider'
  }
  'accounts.continueLimitedAgents': LimitedAgentSwitch | SessionMoveReply
  'accounts.deepseekClearApiKey': DeepSeekCredentialsStatus
  'accounts.deepseekCredentialsStatus': DeepSeekCredentialsStatus
  'accounts.deepseekSaveApiKey': DeepSeekCredentialsStatus
  'accounts.finishClaudeSignIn': ClaudeRateLimitAccountsState
  'accounts.hostSignInCancel': HostAccountSignInStatus
  'accounts.hostSignInStart': HostAccountSignInStatus
  'accounts.hostSignInSubmitCode': HostAccountSignInStatus
  'accounts.hostSignInWait': HostAccountSignInStatus
  'accounts.list': AccountsSnapshot
  'accounts.listData': Pick<AccountsSnapshot, 'opencode' | 'devin' | 'muse'>
  'accounts.minimaxClearApiKey': MiniMaxCredentialsStatus
  'accounts.minimaxClearSessionCookie': MiniMaxCredentialsStatus
  'accounts.minimaxCredentialsStatus': MiniMaxCredentialsStatus
  'accounts.minimaxSaveApiKey': MiniMaxCredentialsStatus
  'accounts.minimaxSaveSessionCookie': MiniMaxCredentialsStatus
  'accounts.removeClaude': ClaudeRateLimitAccountsState
  'accounts.removeCodex': CodexRateLimitAccountsState
  'accounts.removeData': ManagedDataAccountsState
  'accounts.renameClaude': ClaudeRateLimitAccountsState
  'accounts.renameCodex': CodexRateLimitAccountsState
  'accounts.selectClaude': ClaudeAccountSelectResult
  'accounts.selectCodex': CodexRateLimitAccountsState
  'accounts.selectCodexForTarget': CodexRateLimitAccountsState
  'accounts.selectData': ManagedDataAccountsState
  'accounts.usageLimitedAgents': LimitedAgentSwitch | SessionMoveReply
  'accounts.zcodePlanClearApiKey': ZcodePlanCredentialsStatus
  'accounts.zcodePlanCredentialsStatus': ZcodePlanCredentialsStatus
  'accounts.zcodePlanSaveApiKey': ZcodePlanCredentialsStatus
}

/** A chat kept on an account it cannot run on now. For `removed`, the selected account's. */
export type KeptChatAccount = {
  /** `signed_in`: a terminal that waited for its own account, which is back. */
  state: 'removed' | 'signed_out' | 'signed_in'
  /** Null is the system default. */
  accountId: string | null
  label?: string
  /** A terminal's conversation, which a press must name. */
  conversationId?: string
}
