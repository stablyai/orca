import type { RuntimeRpcFailure } from '../remote-runtime/rpc/runtime-rpc-envelope'
import { backendRoleMessages } from './backend-service-constants'
import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_FILESYSTEM_HOST_SEND_CHANNELS
} from './backend-filesystem-ipc-channels'
import {
  BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS,
  BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS,
  BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS
} from './backend-native-chat-ipc-channels'

export const BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD = 'runtime-control.notify'
export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export const BACKEND_RUNTIME_CALL_METHOD = 'runtime-call.dispatch'
export const BACKEND_RUNTIME_SUBSCRIBE_METHOD = 'runtime-subscribe.start'
export function backendRuntimeUnavailableResponse(id: string, message: string): RuntimeRpcFailure {
  return {
    id,
    ok: false,
    error: { code: BACKEND_RUNTIME_UNAVAILABLE_CODE, message },
    _meta: { runtimeId: null }
  }
}

const invokes = new Set<string>([
  ...BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  ...BACKEND_NATIVE_CHAT_IPC_INVOKE_CHANNELS
])
const pushes = new Set<string>([
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  ...BACKEND_NATIVE_CHAT_HOST_SEND_CHANNELS
])

export function isDocumentInvokeChannel(channel: unknown): boolean {
  return typeof channel === 'string' && invokes.has(channel)
}

export function isDocumentNotifyChannel(channel: unknown): boolean {
  return BACKEND_NATIVE_CHAT_IPC_NOTIFY_CHANNELS.some((name) => name === channel)
}

export function isDocumentPushChannel(channel: string): boolean {
  return pushes.has(channel)
}

const unavailableMessages = new Set([
  ...Object.values(backendRoleMessages('runtime')),
  'Orca disconnected. Try again after it reconnects.'
])

export function coreIpcError(error: unknown): unknown {
  if (error instanceof Error && unavailableMessages.has(error.message)) {
    return Object.assign(new Error(`${BACKEND_RUNTIME_UNAVAILABLE_CODE}: ${error.message}`), {
      code: BACKEND_RUNTIME_UNAVAILABLE_CODE
    })
  }
  return error
}
