import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'
import type { BackendPortRpcOptions } from './backend-port-rpc-limits'

export type BackendPort = {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): () => void
  onClose(listener: () => void): () => void
  close(): void
}

export type BackendParsedRequest = {
  id: string
  method: string
  params?: unknown
}

export type BackendParsedResponse = RuntimeRpcResponse<unknown> | { _keepalive: true }

export type BackendPortRpcValidator = {
  parseResponse(message: unknown): BackendParsedResponse | null
  parseRequest(message: unknown): BackendParsedRequest | null
}

export type BackendPortRpcCoreOptions = BackendPortRpcOptions & {
  validator?: BackendPortRpcValidator
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(record, key)?.value
}

function parseSuccessResponse(
  message: Record<string, unknown>
): Extract<RuntimeRpcResponse<unknown>, { ok: true }> | null {
  const id = own(message, 'id')
  if (typeof id !== 'string' || own(message, 'ok') !== true || !Object.hasOwn(message, 'result')) {
    return null
  }
  const meta = own(message, '_meta')
  if (!isRecord(meta)) {
    return null
  }
  const runtimeId = own(meta, 'runtimeId')
  if (typeof runtimeId !== 'string') {
    return null
  }
  return { id, ok: true, result: own(message, 'result'), _meta: { runtimeId } }
}

function parseFailureResponse(
  message: Record<string, unknown>
): Extract<RuntimeRpcResponse<unknown>, { ok: false }> | null {
  const id = own(message, 'id')
  if (typeof id !== 'string' || own(message, 'ok') !== false) {
    return null
  }
  const error = own(message, 'error')
  if (!isRecord(error)) {
    return null
  }
  const code = own(error, 'code')
  const errorMessage = own(error, 'message')
  if (typeof code !== 'string' || typeof errorMessage !== 'string') {
    return null
  }
  const hasMeta = Object.hasOwn(message, '_meta')
  const meta = own(message, '_meta')
  let parsedMeta: { runtimeId: string | null } | undefined
  if (meta !== undefined) {
    if (!isRecord(meta)) {
      return null
    }
    const runtimeId = own(meta, 'runtimeId')
    if (typeof runtimeId !== 'string' && runtimeId !== null) {
      return null
    }
    parsedMeta = { runtimeId }
  }
  return {
    id,
    ok: false,
    error: Object.hasOwn(error, 'data')
      ? { code, message: errorMessage, data: own(error, 'data') }
      : { code, message: errorMessage },
    ...(hasMeta ? { _meta: parsedMeta } : {})
  }
}

function parseLightweightResponse(message: unknown): BackendParsedResponse | null {
  if (!isRecord(message)) {
    return null
  }
  return (
    parseSuccessResponse(message) ??
    parseFailureResponse(message) ??
    (own(message, '_keepalive') === true ? { _keepalive: true } : null)
  )
}

function parseLightweightRequest(message: unknown): BackendParsedRequest | null {
  if (!isRecord(message)) {
    return null
  }
  const id = own(message, 'id')
  const method = own(message, 'method')
  if (
    typeof id !== 'string' ||
    id.length < 1 ||
    id.length > 128 ||
    typeof method !== 'string' ||
    method.length < 1 ||
    method.length > 128
  ) {
    return null
  }
  return Object.hasOwn(message, 'params')
    ? { id, method, params: own(message, 'params') }
    : { id, method }
}

/** Zod-free structural validator for preload windows; server/main callers inject full Zod validation. */
export const lightweightBackendPortRpcValidator: BackendPortRpcValidator = {
  parseResponse: parseLightweightResponse,
  parseRequest: parseLightweightRequest
}
