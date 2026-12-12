import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates RuntimeRpcResponse without pulling Zod into the Electron preload bundle. */
export function parseBackendRpcResponse(message: unknown): RuntimeRpcResponse<unknown> | null {
  if (!isPlainRecord(message) || typeof message.id !== 'string') {
    return null
  }
  if (message.ok === true) {
    if (!isPlainRecord(message._meta) || typeof message._meta.runtimeId !== 'string') {
      return null
    }
    return {
      id: message.id,
      ok: true,
      result: message.result,
      _meta: { runtimeId: message._meta.runtimeId }
    }
  }
  if (message.ok === false) {
    if (
      !isPlainRecord(message.error) ||
      typeof message.error.code !== 'string' ||
      typeof message.error.message !== 'string'
    ) {
      return null
    }
    let meta: { runtimeId: string | null } | undefined
    if (message._meta !== undefined) {
      if (
        !isPlainRecord(message._meta) ||
        (typeof message._meta.runtimeId !== 'string' && message._meta.runtimeId !== null)
      ) {
        return null
      }
      meta = { runtimeId: message._meta.runtimeId }
    }
    return {
      id: message.id,
      ok: false,
      error: {
        code: message.error.code,
        message: message.error.message,
        ...(message.error.data !== undefined ? { data: message.error.data } : {})
      },
      ...(meta !== undefined ? { _meta: meta } : {})
    }
  }
  return null
}

/** Validates BackendRequestSchema without pulling Zod into the Electron preload bundle. */
export function parseBackendRequest(
  message: unknown
): { id: string; method: string; params?: unknown } | null {
  if (
    !isPlainRecord(message) ||
    typeof message.id !== 'string' ||
    message.id.length < 1 ||
    message.id.length > 128 ||
    typeof message.method !== 'string' ||
    message.method.length < 1 ||
    message.method.length > 128
  ) {
    return null
  }
  return { id: message.id, method: message.method, params: message.params }
}
