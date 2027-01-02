import { BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL } from './backend-wsl-ipc-channels'
import { NOTIFICATION_PHONE } from './backend-notifications'
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BACKEND_RENDERER_NOTIFY_CHANNELS,
  BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS
} from './backend-control-lane-channels'
import { BACKEND_WINDOW_GRAPH_IPC_NOTIFY_CHANNELS } from './backend-window-graph-ipc-channels'

export {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RENDERER_NOTIFY_CHANNELS,
  BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
} from './backend-control-lane-channels'

export const BACKEND_RUNTIME_CONTROL_INVOKE_METHOD = 'runtime-control.invoke'
export { BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD } from './backend-document-ipc'
export const BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL = 'system:appearance' as const
export const BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL = 'wsl:windowFocused' as const
export { BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL }
export const BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL = 'system:suspend' as const
export const BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL = 'system:unlock' as const
export const BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL = 'system:driveMounted' as const
/** The `mobile-paced-frames` rollout entry, which only main polls. */
export const BACKEND_PACED_FRAMES_NOTIFY_CHANNEL = 'mobile:pacedFrames' as const
export const BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL = 'system:resume' as const

export const BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS = [
  ...BACKEND_RENDERER_NOTIFY_CHANNELS,
  NOTIFICATION_PHONE,
  'window:visibility',
  'wsl:desktopState',
  BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL,
  'system:presence',
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_DRIVE_MOUNTED_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL,
  BACKEND_PACED_FRAMES_NOTIFY_CHANNEL,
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
