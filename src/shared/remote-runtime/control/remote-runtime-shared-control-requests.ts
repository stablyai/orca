import { sendSharedControlRequest } from './remote-runtime-shared-control-connection-actions'
import { observeRemoteRuntimeHostStatusCapabilities } from '../remote-runtime-client-framing'
import {
  ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY,
  SHARED_CONTROL_CANCELLABLE_UNARY_METHODS
} from '../protocol/orcad-runtime-capabilities'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../rpc/runtime-rpc-staged-reply'
import { sendRetiredSharedControlCleanupRequest } from '../requests/remote-runtime-shared-control-subscription-close'
import type { RuntimeRequestGuard } from '../rpc/runtime-rpc-envelope'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { requestSharedControl } from '../requests/remote-runtime-shared-control-requests'
import { startSharedControlSubscription } from '../requests/remote-runtime-shared-control-subscription-start'
import { sendSharedControlSubscription } from './remote-runtime-shared-control-send'
import type { SharedControlRetiredRequestIds } from '../requests/remote-runtime-shared-control-retired-request-ids'
import type * as SharedControlTypes from './remote-runtime-shared-control-types'
import type { SharedControlBinaryChannels } from './remote-runtime-shared-control-binary-channels'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import { pairedRuntimeConnectionToken } from '../pairing/paired-runtime-connection'

function isCancellableSharedControlMethod(method: string, params: unknown): boolean {
  if (SHARED_CONTROL_CANCELLABLE_UNARY_METHODS.has(method)) {
    return true
  }
  return (
    method === RUNTIME_RPC_CALL_IN_PARTS_METHOD &&
    params !== null &&
    typeof params === 'object' &&
    'method' in params &&
    typeof params.method === 'string' &&
    SHARED_CONTROL_CANCELLABLE_UNARY_METHODS.has(params.method)
  )
}

export class SharedControlRequests {
  private hostSupportsRpcCancel = false

  constructor(
    private readonly host: {
      connection: () => PairedRuntimeConnection
      pendingRequests: Map<string, SharedControlTypes.SharedControlPendingRequest<unknown>>
      subscriptions: Map<string, SharedControlTypes.SharedControlLogicalSubscription<unknown>>
      retiredRequestIds: SharedControlRetiredRequestIds
      ensureReady: (timeoutMs: number, signal?: AbortSignal) => Promise<void>
      sendEncrypted: (payload: unknown) => boolean
      wire: () => Pick<Parameters<typeof sendSharedControlRequest>[0], 'state' | 'channel'>
      closeSubscription: (requestId: string) => void
      captureSendGuard: () => () => void
      binaryChannels: () => SharedControlBinaryChannels | null
    }
  ) {}

  get supportsRpcCancel(): boolean {
    return this.hostSupportsRpcCancel
  }

  observeHostCapabilities(capabilities: readonly string[] | undefined): void {
    this.hostSupportsRpcCancel =
      Array.isArray(capabilities) && capabilities.includes(ORCAD_RPC_CANCEL_RUNTIME_CAPABILITY)
  }

  clearHostCapabilities(): void {
    this.hostSupportsRpcCancel = false
  }

  request<TResult>(
    method: string,
    params: unknown,
    timeoutMs: number,
    envelope?: Parameters<typeof requestSharedControl>[0]['envelope'],
    signal?: AbortSignal,
    send?: Pick<
      Parameters<typeof requestSharedControl>[0],
      'beforeSend' | 'onDispatched' | 'prepareRequest' | 'idlePassive' | 'binaryChannel'
    > & {
      prepareGuard?: RuntimeRequestGuard
      /** Bounds the whole request while socket readiness keeps timeoutMs, so an unreachable host fails fast. */
      responseTimeoutMs?: number
    }
  ): ReturnType<typeof requestSharedControl<TResult>> {
    const { responseTimeoutMs, ...sendOptions } = send ?? {}
    const cancellable = isCancellableSharedControlMethod(method, params)
    const pending = requestSharedControl<TResult>({
      ...sendOptions,
      prepareGuard: send?.prepareGuard
        ? () => send.prepareGuard!(this.host.connection())
        : undefined,
      captureSendGuard: () => this.host.captureSendGuard(),
      pendingRequests: this.host.pendingRequests,
      deviceToken: pairedRuntimeConnectionToken(this.host.connection()),
      method,
      params,
      timeoutMs: responseTimeoutMs ?? timeoutMs,
      envelope,
      ensureReady: () => this.host.ensureReady(timeoutMs, signal),
      send: (requestId) =>
        sendSharedControlRequest({
          ...this.host.wire(),
          requestId,
          pendingRequests: this.host.pendingRequests
        }),
      retireRequestId: (requestId) => this.host.retiredRequestIds.retire(requestId),
      cancelRequestId: cancellable
        ? (requestId) => {
            if (!this.hostSupportsRpcCancel) {
              return false
            }
            sendRetiredSharedControlCleanupRequest({
              retiredRequestIds: this.host.retiredRequestIds,
              deviceToken: pairedRuntimeConnectionToken(this.host.connection()),
              method: 'rpc.cancel',
              params: { requestId },
              idlePassive: true,
              send: (payload) => this.host.sendEncrypted(payload)
            })
            return true
          }
        : undefined,
      signal
    })
    if (method !== 'status.get') {
      return pending
    }
    return pending.then((response) => {
      if (response.ok) {
        observeRemoteRuntimeHostStatusCapabilities(
          this.host.connection().hostPublicKeyB64,
          response.result
        )
        if (
          envelope?.executionHost === undefined &&
          response.result &&
          typeof response.result === 'object' &&
          'runtimeId' in response.result &&
          typeof response.result.runtimeId === 'string' &&
          'capabilities' in response.result &&
          Array.isArray(response.result.capabilities)
        ) {
          this.observeHostCapabilities(response.result.capabilities)
        }
      }
      return response
    })
  }
  async subscribe<TResult>(
    method: string,
    params: unknown,
    timeoutMs: number,
    callbacks: SharedControlTypes.SharedControlSubscriptionCallbacks<TResult>,
    signal?: AbortSignal,
    /** `binaryChannel`: a stream that would otherwise need a socket of its own gets a channel.
     *  `idlePassive`: background traffic; neither its opening nor its cleanup is use of an idle host. */
    stream?: Pick<
      SharedControlTypes.SharedControlLogicalSubscription<unknown>,
      'channelCapabilities' | 'idlePassive' | 'personAsked' | 'executionHost'
    > & { binaryChannel?: true }
  ): Promise<SharedControlTypes.RemoteRuntimeSharedSubscription> {
    const binaryChannels = stream?.binaryChannel ? this.host.binaryChannels() : null
    // A relayed stream must ride a channel: one replayed on a reconnect would skip the relay check.
    if (stream?.executionHost && !binaryChannels) {
      throw remoteRuntimeUnavailableError('Relayed streams need a connection with binary channels.')
    }
    return startSharedControlSubscription({
      subscriptions: this.host.subscriptions,
      deviceToken: pairedRuntimeConnectionToken(this.host.connection()),
      method,
      params,
      callbacks,
      signal,
      ensureReady: () => this.host.ensureReady(timeoutMs, signal),
      sendSubscription: (subscription) =>
        sendSharedControlSubscription({
          subscriptions: this.host.subscriptions,
          subscription,
          deviceToken: pairedRuntimeConnectionToken(this.host.connection()),
          send: (payload) => this.host.sendEncrypted(payload)
        }),
      closeSubscription: (requestId) => this.host.closeSubscription(requestId),
      executionHost: stream?.executionHost,
      idlePassive: stream?.idlePassive,
      personAsked: stream?.personAsked,
      binaryChannel: binaryChannels
        ? {
            assign: (subscription) => binaryChannels.assign(subscription, stream!),
            sendBinary: (subscription, bytes) => binaryChannels.sendData(subscription, bytes),
            // A call on an ended stream would open its channel anew on the host; refuse it as the
            // stream's own socket did once closed.
            sendRequest: (subscription, method, params, timeoutMs, idlePassive) => {
              const ended = (): boolean => subscription.closed || !subscription.sent
              if (ended()) {
                return Promise.reject(remoteRuntimeUnavailableError('The stream has ended.'))
              }
              const { executionHost } = subscription
              const envelope =
                executionHost || idlePassive
                  ? {
                      ...(executionHost ? { executionHost } : {}),
                      ...(idlePassive ? { idlePassive: true as const } : {})
                    }
                  : undefined
              return this.request(method, params, timeoutMs, envelope, undefined, {
                binaryChannel: subscription.binaryChannel,
                beforeSend: () => {
                  if (ended()) {
                    throw remoteRuntimeUnavailableError('The stream has ended.')
                  }
                }
              })
            }
          }
        : undefined
    })
  }
}
