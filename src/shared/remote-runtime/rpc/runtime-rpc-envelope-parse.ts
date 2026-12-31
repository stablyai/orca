import type { RuntimeRpcKeepaliveFrame, RuntimeRpcResponse } from './runtime-rpc-envelope'
import { isPlainRecord } from '../../validation/plain-record'

export type ParsedRuntimeRpcEnvelope = RuntimeRpcResponse<unknown> | RuntimeRpcKeepaliveFrame

export function isKeepaliveFrame(frame: unknown): frame is RuntimeRpcKeepaliveFrame {
  return (
    typeof frame === 'object' &&
    frame !== null &&
    '_keepalive' in frame &&
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: '_keepalive' was checked on the non-null object above.
    (frame as { _keepalive: unknown })._keepalive === true
  )
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  // oxlint-disable-next-line eslint/prefer-object-has-own -- mobile web bundle targets iOS 15.1, which predates Object.hasOwn (iOS 15.4).
  return Object.prototype.hasOwnProperty.call(record, key)
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  return hasOwn(record, key) ? record[key] : undefined
}

function parseSuccessResponse(
  message: Record<string, unknown>
): Extract<RuntimeRpcResponse<unknown>, { ok: true }> | null {
  const id = ownValue(message, 'id')
  if (typeof id !== 'string' || ownValue(message, 'ok') !== true || !hasOwn(message, 'result')) {
    return null
  }
  const meta = ownValue(message, '_meta')
  if (!isPlainRecord(meta)) {
    return null
  }
  const runtimeId = ownValue(meta, 'runtimeId')
  if (typeof runtimeId !== 'string') {
    return null
  }
  return { id, ok: true, result: ownValue(message, 'result'), _meta: { runtimeId } }
}

function parseFailureResponse(
  message: Record<string, unknown>
): Extract<RuntimeRpcResponse<unknown>, { ok: false }> | null {
  const id = ownValue(message, 'id')
  if (typeof id !== 'string' || ownValue(message, 'ok') !== false) {
    return null
  }
  const error = ownValue(message, 'error')
  if (!isPlainRecord(error)) {
    return null
  }
  const code = ownValue(error, 'code')
  const errorMessage = ownValue(error, 'message')
  if (typeof code !== 'string' || typeof errorMessage !== 'string') {
    return null
  }
  const hasMeta = hasOwn(message, '_meta')
  const meta = ownValue(message, '_meta')
  let parsedMeta: { runtimeId: string | null } | undefined
  if (meta !== undefined) {
    if (!isPlainRecord(meta)) {
      return null
    }
    const runtimeId = ownValue(meta, 'runtimeId')
    if (typeof runtimeId !== 'string' && runtimeId !== null) {
      return null
    }
    parsedMeta = { runtimeId }
  }
  return {
    id,
    ok: false,
    error: hasOwn(error, 'data')
      ? { code, message: errorMessage, data: ownValue(error, 'data') }
      : { code, message: errorMessage },
    ...(hasMeta ? { _meta: parsedMeta } : {})
  }
}

/** Zero-Zod validator equivalent to RuntimeRpcEnvelopeSchema (strips unknown fields). */
export function parseRuntimeRpcEnvelope(message: unknown): ParsedRuntimeRpcEnvelope | null {
  if (!isPlainRecord(message)) {
    return null
  }
  return (
    parseSuccessResponse(message) ??
    parseFailureResponse(message) ??
    (ownValue(message, '_keepalive') === true ? { _keepalive: true } : null)
  )
}
