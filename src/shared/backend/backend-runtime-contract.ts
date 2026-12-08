import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  RuntimeRpcEnvelopeSchema,
  type RuntimeRpcFailure,
  type RuntimeRpcResponse
} from '../remote-runtime/rpc/runtime-rpc-envelope'
import type { BackendChannelLimits } from './backend-port-rpc-limits'

/** Single error code returned when a forwarded desktop runtime call or stream loses its backend. */
export const BACKEND_RUNTIME_UNAVAILABLE_CODE = 'backend_unavailable'

export const BACKEND_RUNTIME_CALL_METHOD = 'runtime-call.dispatch'
export const BACKEND_RUNTIME_SUBSCRIBE_METHOD = 'runtime-subscribe.start'
export const BACKEND_RUNTIME_STREAM_EVENT_METHOD = 'runtime-stream.event'
export const BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD = 'runtime-cleanup.connection'

/** Isolated per-channel concurrency budgets for the runtime control port so streams never starve unary calls or secrets. */
export const BACKEND_RUNTIME_RPC_LIMITS: BackendChannelLimits = {
  channels: {
    'runtime-call': 256,
    'runtime-subscribe': 256,
    'runtime-stream': 256,
    'runtime-cleanup': 64,
    secrets: 64
  }
}

export const BackendRuntimeCallParamsSchema = lazyZodSchema(() =>
  z
    .object({
      method: z.string().min(1).max(256),
      params: z.unknown().optional(),
      connectionId: z.string().min(1).max(256),
      orchestration: z
        .object({
          contractVersion: z.number().int().nonnegative(),
          requestId: z.string().min(1).max(256)
        })
        .strip()
        .optional()
    })
    .strip()
)
export type BackendRuntimeCallParams = z.infer<typeof BackendRuntimeCallParamsSchema>

export const BackendRuntimeSubscribeParamsSchema = lazyZodSchema(() =>
  z
    .object({
      subscriptionId: z.string().min(1).max(256),
      method: z.string().min(1).max(256),
      params: z.unknown().optional(),
      connectionId: z.string().min(1).max(256)
    })
    .strip()
)
export type BackendRuntimeSubscribeParams = z.infer<typeof BackendRuntimeSubscribeParamsSchema>

export const BackendRuntimeStreamEventParamsSchema = lazyZodSchema(() =>
  z
    .object({
      subscriptionId: z.string().min(1).max(256),
      response: RuntimeRpcEnvelopeSchema
    })
    .strip()
)
export type BackendRuntimeStreamEventParams = {
  subscriptionId: string
  response: RuntimeRpcResponse<unknown>
}

export const BackendRuntimeCleanupConnectionParamsSchema = lazyZodSchema(() =>
  z
    .object({
      connectionId: z.string().min(1).max(256)
    })
    .strip()
)
export type BackendRuntimeCleanupConnectionParams = z.infer<
  typeof BackendRuntimeCleanupConnectionParamsSchema
>

export function backendRuntimeUnavailableResponse(id: string, message: string): RuntimeRpcFailure {
  return {
    id,
    ok: false,
    error: {
      code: BACKEND_RUNTIME_UNAVAILABLE_CODE,
      message
    },
    _meta: { runtimeId: null }
  }
}
