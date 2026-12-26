/** Local desktop tool channels (agent detection, CLI auto-update, avatar generation) owned by the desktop backend. */

export const PREFLIGHT_IPC_CHANNELS = [
  'preflight:check',
  'preflight:detectAgents',
  'preflight:zcodeInteractiveCapability',
  'preflight:refreshAgents',
  'preflight:detectRemoteAgents',
  'preflight:detectRemoteWindowsTerminalCapabilities'
] as const

export const AGENT_CLI_AUTO_UPDATE_IPC_CHANNELS = [
  'agentCliAutoUpdate:getState',
  'agentCliAutoUpdate:evaluate',
  'agentCliAutoUpdate:answerCard'
] as const

export const AVATAR_GENERATION_IPC_CHANNELS = [
  'avatarGeneration:capability',
  'avatarGeneration:antigravitySignIn',
  'avatarGeneration:generate',
  'avatarGeneration:cancel'
] as const

export const BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS = [
  ...PREFLIGHT_IPC_CHANNELS,
  ...AGENT_CLI_AUTO_UPDATE_IPC_CHANNELS,
  ...AVATAR_GENERATION_IPC_CHANNELS
] as const

export const BACKEND_LOCAL_TOOLS_HOST_SEND_CHANNELS = ['agentCliAutoUpdate:changed'] as const
