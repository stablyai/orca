import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS } from './backend-desktop-state-ipc-channels'
import { BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS } from './backend-native-chat-ipc-channels'
import {
  BACKEND_TELEMETRY_MAIN_TRACK_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_OWNER_REVOKED_NOTIFY_CHANNEL
} from './backend-telemetry-ipc-channels'
import { BACKEND_WINDOW_GRAPH_IPC_NOTIFY_CHANNELS } from './backend-window-graph-ipc-channels'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from './backend-window-host-contract'
import { BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS } from './backend-window-relay-channels'
import { BACKEND_CATALOG_EDIT_IPC_INVOKE_CHANNELS } from './backend-worktree-ipc-channels'

export const BACKEND_RUNTIME_CONTROL_INVOKE_METHOD = 'runtime-control.invoke'
export const BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD = 'runtime-control.notify'
export const BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL = 'app:stageBeforeUnloadCheckpoint' as const
/** Main-only control invoke channel for desktop-native callbacks into the backend core. */
export const BACKEND_DESKTOP_CORE_CHANNEL = 'desktop:core' as const
export const BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL = 'wsl:windowFocused' as const
export const BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL = 'wsl:distroLaunched' as const
export const BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL = 'system:suspend' as const
export const BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL = 'system:resume' as const

export const BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS = [
  ...BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS,
  ...BACKEND_CATALOG_EDIT_IPC_INVOKE_CHANNELS,
  'runtime:syncWindowGraph',
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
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
  ...BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS,
  ...BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS
] as const

export const BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS = [
  ...BACKEND_RENDERER_NOTIFY_CHANNELS,
  'window:visibility',
  BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_MAIN_WINDOW_LOADED_NOTIFY_CHANNEL,
  BACKEND_TELEMETRY_OWNER_REVOKED_NOTIFY_CHANNEL,
  ...BACKEND_WINDOW_GRAPH_IPC_NOTIFY_CHANNELS
] as const

const CONTROL_INVOKE_CHANNELS = new Set<string>(BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS)

export function isBackendRuntimeControlInvokeChannel(channel: string): boolean {
  return CONTROL_INVOKE_CHANNELS.has(channel)
}

export function backendIpcNotifyParamsSchema<const T extends readonly [string, ...string[]]>(
  channels: T
) {
  return lazyZodSchema(() =>
    z.object({
      channel: z.enum(channels),
      args: z.array(z.unknown()).max(4),
      senderId: z.number().int().nonnegative()
    })
  )
}

export function backendIpcInvokeParamsSchema<const T extends readonly [string, ...string[]]>(
  channels: T,
  allow?: (channel: T[number]) => boolean
) {
  return lazyZodSchema(() => {
    const channel = allow ? z.enum(channels).refine(allow) : z.enum(channels)
    return z.object({
      channel,
      args: z.array(z.unknown()).max(4),
      senderId: z.number().int().nonnegative(),
      senderWindow: z
        .object({
          windowKey: z.string().min(1),
          kind: z.enum(['main', 'workspace', 'tab', 'project', 'bot']),
          windowId: z.number().int().positive().optional()
        })
        .optional()
    })
  })
}

export const BackendRuntimeControlInvokeParamsSchema = backendIpcInvokeParamsSchema(
  BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS
)

export const BackendRuntimeControlNotifyParamsSchema = backendIpcNotifyParamsSchema(
  BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS
)
