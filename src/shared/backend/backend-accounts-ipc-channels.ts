/** Account, config-sync, API-key credential, and provider-status IPC channels owned by the desktop backend. */

export const CLAUDE_ACCOUNT_IPC_CHANNELS = [
  'claudeAccounts:list',
  'claudeAccounts:add',
  'claudeAccounts:cancelPendingLogin',
  'claudeAccounts:reauthenticate',
  'claudeAccounts:waitForSignInLink',
  'claudeAccounts:remove',
  'claudeAccounts:rename',
  'claudeAccounts:select',
  'claudeAccounts:moveUnheldRunningSessions'
] as const

export const CODEX_ACCOUNT_IPC_CHANNELS = [
  'codexAccounts:listStalePanes',
  'codexAccounts:listRecordedPaneLanes',
  'codexAccounts:forgetStalePanes',
  'codexAccounts:list',
  'codexAccounts:add',
  'codexAccounts:cancelPendingLogin',
  'codexAccounts:pendingLoginUrl',
  'codexAccounts:reauthenticate',
  'codexAccounts:remove',
  'codexAccounts:rename',
  'codexAccounts:select'
] as const

export const CODEX_CONFIG_SYNC_IPC_CHANNELS = ['codexConfigSync:status'] as const

export const OPENCODE_GO_CREDENTIALS_CHANNELS = [
  'opencodeGoCredentials:getStatus',
  'opencodeGoCredentials:saveApiKey',
  'opencodeGoCredentials:clearApiKey'
] as const

export const MINIMAX_CREDENTIALS_CHANNELS = [
  'minimaxCredentials:getStatus',
  'minimaxCredentials:saveCookie',
  'minimaxCredentials:clearCookie',
  'minimaxCredentials:saveApiKey',
  'minimaxCredentials:clearApiKey'
] as const

export const ZCODE_PLAN_CREDENTIALS_CHANNELS = [
  'zcodePlanCredentials:getStatus',
  'zcodePlanCredentials:saveApiKey',
  'zcodePlanCredentials:clearApiKey',
  'zcodePlanCredentials:savePlan',
  'zcodePlanCredentials:removePlan',
  'zcodePlanCredentials:selectPlan'
] as const

export const DEEPSEEK_CREDENTIALS_CHANNELS = [
  'deepseekCredentials:getStatus',
  'deepseekCredentials:saveApiKey',
  'deepseekCredentials:clearApiKey'
] as const

export const GROK_ACCOUNT_CHANNELS = ['grokAccounts:getStatus'] as const

export const CURSOR_ACCOUNT_CHANNELS = ['cursorAccounts:getStatus'] as const

export const COPILOT_ACCOUNT_CHANNELS = ['copilotAccounts:getStatus'] as const

export const BACKEND_ACCOUNTS_IPC_INVOKE_CHANNELS = [
  ...CLAUDE_ACCOUNT_IPC_CHANNELS,
  ...CODEX_ACCOUNT_IPC_CHANNELS,
  ...CODEX_CONFIG_SYNC_IPC_CHANNELS,
  ...OPENCODE_GO_CREDENTIALS_CHANNELS,
  ...MINIMAX_CREDENTIALS_CHANNELS,
  ...ZCODE_PLAN_CREDENTIALS_CHANNELS,
  ...DEEPSEEK_CREDENTIALS_CHANNELS,
  ...GROK_ACCOUNT_CHANNELS,
  ...CURSOR_ACCOUNT_CHANNELS,
  ...COPILOT_ACCOUNT_CHANNELS
] as const

export const BACKEND_ACCOUNTS_HOST_SEND_CHANNELS = ['codexAccounts:pendingLoginUrlChanged'] as const
