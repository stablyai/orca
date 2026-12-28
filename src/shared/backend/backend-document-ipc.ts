import { backendRoleMessages } from './backend-service-constants'
import { BACKEND_GIT_IPC_INVOKE_CHANNELS } from './backend-filesystem-ipc-channels'

export const BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD = 'runtime-ipc.invoke'
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export function isDocumentInvokeChannel(channel: unknown): boolean {
  // The upstream watch moves with filesystem events.
  return (
    channel !== 'git:setStatusUpstreamRefWatch' &&
    BACKEND_GIT_IPC_INVOKE_CHANNELS.some((name) => name === channel)
  )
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
