import { SSH_TERMINAL_INPUT } from './backend-ssh-ipc-channels'
import { BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL } from './backend-telemetry-ipc-channels'
import { BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS } from './backend-desktop-state-ipc-channels'
import { BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS } from './backend-native-chat-ipc-channels'
import { BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS } from './backend-window-relay-channel-names'
import { BACKEND_CATALOG_EDIT_IPC_INVOKE_CHANNELS } from './backend-worktree-ipc-channels'

export const BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL = 'app:stageBeforeUnloadCheckpoint' as const
/** Main-only control invoke channel for desktop-native callbacks into the backend core. */
export const BACKEND_DESKTOP_CORE_CHANNEL = 'desktop:core' as const
/** Main-only control invoke channel for window host callbacks into backend ownership. */
export const BACKEND_WINDOW_HOST_CORE_CHANNEL = 'windowHost:core' as const

export const NOTIFICATION_FACTS = 'desktop:notificationFacts'

export const BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS = [
  ...BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS,
  ...BACKEND_CATALOG_EDIT_IPC_INVOKE_CHANNELS,
  'runtime:syncWindowGraph',
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  NOTIFICATION_FACTS,
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL
] as const

/** One-way notify channels forwarded from Electron main to the desktop backend. */
export const BACKEND_RENDERER_NOTIFY_CHANNELS = [
  'agentStatus:drop',
  'agentStatus:reconcileEndedProcess',
  'agentStatus:dropByTabPrefix',
  'agentStatus:retirePaneAuthority',
  'agentStatus:restorePaneAuthority',
  'agentStatus:transferPaneAuthority',
  'agentStatus:listVerdicts',
  ...SSH_TERMINAL_INPUT,
  ...BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS,
  ...BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS
] as const
