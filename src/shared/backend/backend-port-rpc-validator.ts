import type { RuntimeRpcResponse } from '../remote-runtime/rpc/runtime-rpc-envelope'
import { parseRuntimeRpcEnvelope } from '../remote-runtime/rpc/runtime-rpc-envelope-parse'
import type { BackendPortRpcOptions } from './backend-port-rpc-limits'
import { isPlainRecord } from '../validation/plain-record'

export type BackendPort = {
  postMessage(message: unknown, transfer?: MessagePort): void
  onMessage(listener: (message: unknown, ports?: { close(): void }[]) => void): () => void
  onClose(listener: () => void): () => void
  close(): void
}

type BackendParsedRequest = {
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

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function parseLightweightResponse(message: unknown): BackendParsedResponse | null {
  return parseRuntimeRpcEnvelope(message)
}

function parseLightweightRequest(message: unknown): BackendParsedRequest | null {
  if (!isPlainRecord(message)) {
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
