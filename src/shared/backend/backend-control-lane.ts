import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  BACKEND_SESSION_IPC_INVOKE_CHANNELS,
  BACKEND_UI_IPC_INVOKE_CHANNELS
} from './backend-desktop-state-ipc-channels'
import { BACKEND_WINDOW_GRAPH_IPC_NOTIFY_CHANNELS } from './backend-window-graph-ipc-channels'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from './backend-window-host-contract'

export const BACKEND_RUNTIME_CONTROL_INVOKE_METHOD = 'runtime-control.invoke'
export const BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD = 'runtime-control.notify'
export const BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL = 'app:stageBeforeUnloadCheckpoint' as const

export const BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS = [
  ...BACKEND_SESSION_IPC_INVOKE_CHANNELS,
  ...BACKEND_UI_IPC_INVOKE_CHANNELS,
  'runtime:syncWindowGraph',
  BACKEND_WINDOW_HOST_CORE_CHANNEL,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL
] as const

export type BackendRuntimeControlInvokeChannel =
  (typeof BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS)[number]

export const BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS = [
  'window:visibility',
  ...BACKEND_WINDOW_GRAPH_IPC_NOTIFY_CHANNELS
] as const

export type BackendRuntimeControlNotifyChannel =
  (typeof BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS)[number]

const CONTROL_INVOKE_CHANNELS = new Set<string>(BACKEND_RUNTIME_CONTROL_INVOKE_CHANNELS)
const CONTROL_NOTIFY_CHANNELS = new Set<string>(BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS)

export function isBackendRuntimeControlInvokeChannel(channel: string): boolean {
  return CONTROL_INVOKE_CHANNELS.has(channel)
}

export function isBackendRuntimeControlNotifyChannel(channel: string): boolean {
  return CONTROL_NOTIFY_CHANNELS.has(channel)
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
export type BackendRuntimeControlInvokeParams = z.infer<
  typeof BackendRuntimeControlInvokeParamsSchema
>

export const BackendRuntimeControlNotifyParamsSchema = backendIpcNotifyParamsSchema(
  BACKEND_RUNTIME_CONTROL_NOTIFY_CHANNELS
)
export type BackendRuntimeControlNotifyParams = z.infer<
  typeof BackendRuntimeControlNotifyParamsSchema
>
