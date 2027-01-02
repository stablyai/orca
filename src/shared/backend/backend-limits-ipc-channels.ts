/** Rate-limit IPC invoke and host-send channels owned by the desktop backend. */

export const RATE_LIMIT_IPC_CHANNELS = [
  'rateLimits:get',
  'rateLimits:getReadings',
  'rateLimits:refresh',
  'rateLimits:refreshOnOwnerReturn',
  'rateLimits:refreshCodexForTarget',
  'rateLimits:consumeCodexResetCredit',
  'rateLimits:refreshClaudeForTarget',
  'rateLimits:fetchInactiveClaudeAccounts',
  'rateLimits:fetchInactiveCodexAccounts',
  'rateLimits:fetchInactiveAntigravityAccounts',
  'rateLimits:refreshGrok',
  'rateLimits:refreshKimi',
  'rateLimits:refreshCursor',
  'rateLimits:refreshCopilot',
  'rateLimits:refreshOpenCodeGo',
  'rateLimits:refreshZcode',
  'rateLimits:refreshDeepSeek',
  'rateLimits:refreshCodebuddy',
  'rateLimits:refreshAntigravity',
  'rateLimits:readUsageForRuntimeTarget',
  'rateLimits:readAntigravityUsageForTarget'
] as const

export const BACKEND_LIMITS_IPC_INVOKE_CHANNELS = RATE_LIMIT_IPC_CHANNELS

export const RATE_LIMIT_UPDATE_CHANNEL = 'rateLimits:update' as const
export const RATE_LIMIT_USAGE_UPDATE_CHANNEL = 'rateLimits:usageUpdate' as const

export const BACKEND_LIMITS_HOST_SEND_CHANNELS = [
  RATE_LIMIT_UPDATE_CHANNEL,
  RATE_LIMIT_USAGE_UPDATE_CHANNEL
] as const
