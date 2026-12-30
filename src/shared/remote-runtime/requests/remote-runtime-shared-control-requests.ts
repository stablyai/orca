import { randomUUID } from 'node:crypto'
import { abortSignalReason } from '../../concurrency/abort-signal-reason'
import {
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES,
  serializeRemoteRuntimeRpcRequest
} from '../remote-runtime-memory-limits'
import {
  prepareRemoteRuntimeRequest,
  releaseRemoteRuntimePreparedRequest,
  type RemoteRuntimePreparedRequest
} from './remote-runtime-prepared-request-admission'
import { remoteRuntimeTimeoutError } from './remote-runtime-request-frames'
import { withRemoteRuntimeRequestUnsent } from '../remote-runtime-client-error'
import type {
  RuntimeOrchestrationEnvelope,
  RuntimeRequestPreparation,
  RuntimeRpcResponse
} from '../rpc/runtime-rpc-envelope'
import { serializePreparedRemoteRuntimeRequest } from './remote-runtime-request-preparation'
import { toRemoteRuntimeClientError } from '../control/remote-runtime-shared-control-protocol'
import { rejectSharedControlPendingRequest } from '../control/remote-runtime-shared-control-state'
import type { SharedControlPendingRequest } from '../control/remote-runtime-shared-control-types'

const MAX_RETAINED_METHOD_CHARS = 256

export function requestSharedControl<TResult>(args: {
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>
  deviceToken: string
  method: string
  params: unknown
  timeoutMs: number
  envelope?: RuntimeOrchestrationEnvelope
  /** Picks the params actually sent, e.g. the prefix of a batch that fits the host's request bound. */
  prepareRequest?: RuntimeRequestPreparation
  ensureReady: () => Promise<void>
  send: (requestId: string) => boolean
  retireRequestId?: (requestId: string) => void
  /** Notifies a supporting host to abort a dispatched cancellable request; returns false if unsupported. */
  cancelRequestId?: (requestId: string) => boolean
  signal?: AbortSignal
  // Only long-polls opt into keepalive refresh; short RPCs retain absolute deadlines.
  refreshTimeoutOnKeepalive?: boolean
  /** Runs once the socket is ready, just before sending; a throw rejects without sending. */
  beforeSend?: () => void
  /** Runs right after the request frame is written to the socket, before waiting for its reply. */
  onDispatched?: () => void
  /** Tags a background request so an idle host doesn't count it as use. */
  idlePassive?: boolean
  binaryChannel?: number
  prepareGuard?: () => Promise<() => boolean | void>
  captureSendGuard?: () => () => void
}): Promise<RuntimeRpcResponse<TResult>> {
  const { ensureReady, pendingRequests, send } = args
  if (args.signal?.aborted) {
    return Promise.reject(abortSignalReason(args.signal))
  }
  const requestId = randomUUID()
  let preparedRequest: RemoteRuntimePreparedRequest
  try {
    preparedRequest = prepareRemoteRuntimeRequest(pendingRequests, () =>
      serializePreparedRemoteRuntimeRequest(
        (params, envelope) =>
          serializeRemoteRuntimeRpcRequest({
            requestId,
            deviceToken: args.deviceToken,
            method: args.method,
            params,
            envelope,
            idlePassive: args.idlePassive,
            binaryChannel: args.binaryChannel,
            // Why: prepareRequest measures oversized candidates, then picks params that fit.
            maxBytes: args.prepareRequest
              ? undefined
              : REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES
          }),
        args.params,
        args.envelope,
        args.prepareRequest
      )
    )
  } catch (error) {
    return Promise.reject(error)
  }
  return new Promise<RuntimeRpcResponse<TResult>>((resolve, reject) => {
    let dispatched = false
    const onAbort = (): void => {
      if (!pendingRequests.has(requestId)) {
        return
      }
      if (dispatched && args.cancelRequestId && !args.cancelRequestId(requestId)) {
        // Host cannot cancel this dispatched read: keep the pending entry until reply, timeout,
        // or socket close so the Desktop queue slot stays held while the host keeps working.
        return
      }
      if (dispatched) {
        args.retireRequestId?.(requestId)
      }
      rejectSharedControlPendingRequest(pendingRequests, requestId, abortSignalReason(args.signal!))
    }
    const deadline = performance.now() + args.timeoutMs
    const timeout = setTimeout(() => {
      const pending = pendingRequests.get(requestId)
      if (!pending) {
        return
      }
      pendingRequests.delete(requestId)
      releaseRemoteRuntimePreparedRequest(pending)
      args.retireRequestId?.(requestId)
      if (dispatched) {
        args.cancelRequestId?.(requestId)
      }
      // Why: one stalled method does not prove the shared socket is dead;
      // socket liveness owns connection-wide teardown so other RPCs survive.
      pending.reject(remoteRuntimeTimeoutError())
    }, args.timeoutMs)
    pendingRequests.set(requestId, {
      method: args.method.slice(0, MAX_RETAINED_METHOD_CHARS),
      resolve: resolve as (response: RuntimeRpcResponse<unknown>) => void,
      reject,
      timeout,
      preparedRequest,
      refreshTimeoutOnKeepalive: args.refreshTimeoutOnKeepalive ?? false
    })
    args.signal?.addEventListener('abort', onAbort, { once: true })
    const removeAbortListener = (): void => args.signal?.removeEventListener('abort', onAbort)
    const pending = pendingRequests.get(requestId)
    if (pending) {
      const resolvePending = pending.resolve
      const rejectPending = pending.reject
      pending.resolve = (response) => {
        removeAbortListener()
        resolvePending(response)
      }
      pending.reject = (error) => {
        removeAbortListener()
        rejectPending(dispatched ? error : withRemoteRuntimeRequestUnsent(error))
      }
    }
    if (args.signal?.aborted) {
      onAbort()
      return
    }
    const isCurrent = (): boolean => {
      if (pendingRequests.get(requestId) !== pending || args.signal?.aborted) {
        return false
      }
      if (performance.now() >= deadline) {
        rejectSharedControlPendingRequest(pendingRequests, requestId, remoteRuntimeTimeoutError())
        return false
      }
      return true
    }
    const run = async (): Promise<void> => {
      if (args.prepareGuard) {
        for (;;) {
          const commit = await args.prepareGuard()
          if (!isCurrent()) {
            return
          }
          if (commit() !== false) {
            break
          }
        }
      }
      try {
        await ensureReady()
      } catch (error) {
        throw toRemoteRuntimeClientError(error)
      }
      if (!isCurrent()) {
        return
      }
      const sendGuard = args.captureSendGuard?.()
      for (;;) {
        const commit = args.prepareGuard ? await args.prepareGuard() : undefined
        if (!isCurrent()) {
          return
        }
        try {
          sendGuard?.()
          args.beforeSend?.()
        } catch (error) {
          throw toRemoteRuntimeClientError(error)
        }
        if (commit?.() === false) {
          continue
        }
        // Set first: a failed write may still have left.
        dispatched = true
        if (send(requestId)) {
          args.onDispatched?.()
        }
        break
      }
    }
    void run().catch((error: unknown) =>
      rejectSharedControlPendingRequest(
        pendingRequests,
        requestId,
        error instanceof Error ? error : new Error(String(error))
      )
    )
  })
}
