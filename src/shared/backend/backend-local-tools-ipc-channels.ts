import { WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL } from '../remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'

/** Local desktop tool channels (agent detection, CLI auto-update, avatar generation, WSL distro check) owned by the desktop backend. */

export const PREFLIGHT_IPC_CHANNELS = [
  'preflight:check',
  'preflight:detectAgents',
  'preflight:zcodeInteractiveCapability',
  'preflight:refreshAgents',
  'preflight:detectRemoteAgents'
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
  'agentCliAutoUpdate:receipts',
  ...AVATAR_GENERATION_IPC_CHANNELS,
  WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL
] as const

export const BACKEND_LOCAL_TOOLS_HOST_SEND_CHANNELS = [
  'agentCliAutoUpdate:changed',
  'agentCliAutoUpdate:receiptsChanged'
] as const
