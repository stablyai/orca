import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { releaseRemoteRuntimePreparedRequest } from '../requests/remote-runtime-prepared-request-admission'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import type { RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import type {
  SharedControlLogicalSubscription,
  SharedControlPendingRequest,
  SharedControlReadyWaiter
} from './remote-runtime-shared-control-types'
import { getSubscriptionId, isEndResult } from './remote-runtime-shared-control-protocol'
import {
  isTerminalStreamEnd,
  SHARED_TERMINAL_STREAM_CUT_CODE
} from '../../terminal/stream/terminal-stream-end-verdict'
import { tagRuntimeSubscriptionReplayResponse } from '../rpc/runtime-subscription-replay'

export function rejectSharedControlPendingRequest(
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>,
  requestId: string,
  error: Error
): void {
  const pending = pendingRequests.get(requestId)
  if (!pending) {
    return
  }
  pendingRequests.delete(requestId)
  clearTimeout(pending.timeout)
  releaseRemoteRuntimePreparedRequest(pending)
  pending.reject(error)
}

export function resolveSharedControlPendingResponse(
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>,
  requestId: string,
  response: RuntimeRpcResponse<unknown>
): void {
  const pending = pendingRequests.get(requestId)
  if (!pending) {
    return
  }
  pendingRequests.delete(requestId)
  clearTimeout(pending.timeout)
  releaseRemoteRuntimePreparedRequest(pending)
  pending.resolve(response)
}

export function refreshSharedControlPendingRequestTimeouts(
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>
): void {
  for (const pending of pendingRequests.values()) {
    // Unrelated keepalives must not extend a stuck short RPC’s deadline.
    if (!pending.refreshTimeoutOnKeepalive) {
      continue
    }
    const timeout = pending.timeout as ReturnType<typeof setTimeout> & { refresh?: () => void }
    timeout.refresh?.()
  }
}

export function rejectAllSharedControlPendingRequests(
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>,
  error?: Error
): void {
  const closeError = error ?? remoteRuntimeUnavailableError()
  for (const [requestId, pending] of pendingRequests) {
    clearTimeout(pending.timeout)
    pendingRequests.delete(requestId)
    releaseRemoteRuntimePreparedRequest(pending)
    pending.reject(closeError)
  }
}

export function markSharedControlSubscriptionsUnsent(
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>
): void {
  for (const subscription of subscriptions.values()) {
    subscription.sent = false
  }
}

export function finishSharedControlSubscription(
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>,
  subscription: SharedControlLogicalSubscription<unknown>,
  notifyClose: boolean,
  error?: RemoteRuntimeClientError
): void {
  if (subscription.closed) {
    return
  }
  subscription.closed = true
  subscriptions.delete(subscription.requestId)
  if (error) {
    subscription.callbacks.onError(error)
  }
  if (notifyClose) {
    subscription.callbacks.onClose?.()
  }
}

export function resolveSharedControlReadyWaiters(waiters: SharedControlReadyWaiter[]): void {
  for (const waiter of waiters.splice(0)) {
    waiter.resolve()
  }
}

export function rejectSharedControlReadyWaiters(
  waiters: SharedControlReadyWaiter[],
  error: Error
): void {
  for (const waiter of waiters.splice(0)) {
    waiter.reject(error)
  }
}

export function handleSharedControlSubscriptionResponse(
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>,
  subscription: SharedControlLogicalSubscription<unknown>,
  response: RuntimeRpcResponse<unknown>
): void {
  // End the replay window even on error: no remote ID will arrive for a later close to clean up.
  subscription.awaitingResubscribe = false
  if (!response.ok) {
    subscription.sent = false
  }
  if (response.ok) {
    const subscriptionId = getSubscriptionId(response.result)
    if (subscriptionId) {
      subscription.remoteSubscriptionId = subscriptionId
    }
  }
  let delivered = response
  if (subscription.pendingReplayTag) {
    subscription.pendingReplayTag = false
    if (response.ok) {
      delivered = tagRuntimeSubscriptionReplayResponse(response)
    }
  }
  subscription.callbacks.onResponse(delivered)
  // A channel stream's error ended it on the host, which released its channel.
  if (response.ok && isEndResult(response.result)) {
    // An older host closed the whole channel for one terminal: the others must resubscribe.
    const cut =
      subscription.binaryChannel !== undefined && isTerminalStreamEnd(response.result)
        ? new RemoteRuntimeClientError(
            SHARED_TERMINAL_STREAM_CUT_CODE,
            'Remote runtime connection closed.'
          )
        : undefined
    finishSharedControlSubscription(subscriptions, subscription, cut !== undefined, cut)
  } else if (!response.ok && subscription.binaryChannel !== undefined) {
    finishSharedControlSubscription(subscriptions, subscription, true)
  }
}

export function closeSharedControlSocketState(args: {
  readyWaiters: SharedControlReadyWaiter[]
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>
  channel: { close: () => void } | null
  error?: Error
  preserveReadyWaitersAndPendingRequests?: boolean
}): void {
  if (!args.preserveReadyWaitersAndPendingRequests) {
    rejectSharedControlReadyWaiters(
      args.readyWaiters,
      args.error ?? remoteRuntimeUnavailableError()
    )
    rejectAllSharedControlPendingRequests(args.pendingRequests, args.error)
  }
  markSharedControlSubscriptionsUnsent(args.subscriptions)
  try {
    args.channel?.close()
  } catch {
    // Best-effort cleanup of remote runtime control socket.
  }
}
