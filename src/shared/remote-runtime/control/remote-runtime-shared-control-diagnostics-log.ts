import type {
  SharedControlConnectionState,
  SharedControlLogicalSubscription,
  SharedControlPendingRequest,
  SharedControlSocketCloseCause
} from './remote-runtime-shared-control-types'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { readyPeerEvidenceOf } from '../e2ee/paired-e2ee-ready-evidence'
import { SharedControlCloseSampler } from './remote-runtime-shared-control-close-sampler'
import {
  RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES,
  RECONNECT_CIRCUIT_OPEN_DELAY_MS
} from './remote-runtime-shared-control-reconnect'

const closeWarnings = new SharedControlCloseSampler((summary) =>
  console.warn('[remote-runtime.shared-control] socket closes not logged individually', summary)
)

export function logSharedControlSocketClose(args: {
  environmentId?: string
  cause: SharedControlSocketCloseCause
  state: SharedControlConnectionState
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>
  lastClose: { code: number; reason: string } | null
  error?: Error
}): void {
  if (!args.error && !args.lastClose) {
    return
  }
  const environmentId = args.environmentId ?? 'unknown'
  // Why: a host refusing every dial closes a socket per attempt; past a few, closes are counted.
  // lastClose may be an earlier socket's: only this close's own cause picks the code.
  const closeCode = args.cause === 'socket_close' ? (args.lastClose?.code ?? null) : null
  const key = { environmentId, cause: args.cause, closeCode, state: args.state }
  if (!closeWarnings.admit(key)) {
    return
  }
  const peerHandshake =
    args.error instanceof RemoteRuntimeClientError
      ? readyPeerEvidenceOf(args.error.data)
      : undefined
  console.warn('[remote-runtime.shared-control] socket closed', {
    environmentId,
    cause: args.cause,
    state: args.state,
    pendingMethods: Array.from(args.pendingRequests.values()).map((request) => request.method),
    subscriptionMethods: Array.from(args.subscriptions.values()).map(
      (subscription) => subscription.method
    ),
    lastClose: args.lastClose,
    error: args.error?.message ?? null,
    ...(peerHandshake ? { peerHandshake } : {})
  })
}

/** Once per episode: the circuit's retries are minutes apart until a stable ready or a wake. */
export function logSharedControlReconnectCircuitOpen(environmentId: string | undefined): void {
  console.warn('[remote-runtime.shared-control] reconnect circuit open', {
    environmentId: environmentId ?? 'unknown',
    consecutiveFailures: RECONNECT_CIRCUIT_OPEN_AFTER_FAILURES,
    retryIntervalMs: RECONNECT_CIRCUIT_OPEN_DELAY_MS
  })
}

export function logUnknownSharedControlResponse(args: {
  environmentId?: string
  responseId: string
  pendingRequests: Map<string, SharedControlPendingRequest<unknown>>
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>
}): void {
  console.warn('[remote-runtime.shared-control] unknown response id', {
    environmentId: args.environmentId ?? 'unknown',
    responseId: args.responseId,
    pendingMethods: Array.from(args.pendingRequests.values()).map((request) => request.method),
    subscriptionMethods: Array.from(args.subscriptions.values()).map(
      (subscription) => subscription.method
    )
  })
}
