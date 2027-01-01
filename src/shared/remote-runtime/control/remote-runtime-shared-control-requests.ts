import { sendSharedControlRequest } from './remote-runtime-shared-control-connection-actions'
import {
  GIT_DIFF_TOO_LARGE_CODE,
  readsStagedGitDiff
} from '../../git/diff/git-diff-transport-budget'
import { readRuntimeRpcStagedReply } from '../requests/runtime-rpc-staged-reply-read'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
  type RuntimeRpcStagedReplyPart
} from '../rpc/runtime-rpc-staged-reply'
import { observeRemoteRuntimeHostStatusCapabilities } from '../remote-runtime-client-framing'
import type { RuntimeRequestGuard } from '../rpc/runtime-rpc-envelope'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { requestSharedControl } from '../requests/remote-runtime-shared-control-requests'
import { startSharedControlSubscription } from '../requests/remote-runtime-shared-control-subscription-start'
import { sendSharedControlSubscription } from './remote-runtime-shared-control-send'
import type { SharedControlRetiredRequestIds } from '../requests/remote-runtime-shared-control-retired-request-ids'
import type * as SharedControlTypes from './remote-runtime-shared-control-types'
import type { SharedControlBinaryChannels } from './remote-runtime-shared-control-binary-channels'
import {
  remoteRuntimeTimeoutError,
  remoteRuntimeUnavailableError
} from '../requests/remote-runtime-request-frames'
import { pairedRuntimeConnectionToken } from '../pairing/paired-runtime-connection'

export class SharedControlRequests {
  constructor(
    private readonly host: {
      connection: () => PairedRuntimeConnection
      clientCapabilities: () => readonly string[] | undefined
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
    const stagedDiff =
      !envelope?.executionHost &&
      send?.binaryChannel === undefined &&
      readsStagedGitDiff(method, this.host.clientCapabilities())
    const deadline = stagedDiff ? performance.now() + (responseTimeoutMs ?? timeoutMs) : undefined
    let sameSocket: (() => void) | undefined
    const pending = requestSharedControl<TResult>({
      ...sendOptions,
      prepareGuard: send?.prepareGuard
        ? () => send.prepareGuard!(this.host.connection())
        : undefined,
      captureSendGuard: () => {
        const guard = this.host.captureSendGuard()
        if (stagedDiff) {
          sameSocket = guard
        }
        return guard
      },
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
      signal
    })
    if (deadline !== undefined) {
      return pending.then(async (response) => {
        const reply = await readRuntimeRpcStagedReply(response, (part) => {
          const remaining = deadline - performance.now()
          if (remaining <= 0) {
            throw remoteRuntimeTimeoutError()
          }
          sameSocket?.()
          return this.request<RuntimeRpcStagedReplyPart>(
            RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
            part,
            remaining,
            undefined,
            signal,
            { beforeSend: sameSocket, idlePassive: send?.idlePassive }
          )
        })
        return !reply.ok && reply.error.code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE
          ? { ...reply, error: { ...reply.error, code: GIT_DIFF_TOO_LARGE_CODE } }
          : reply
      })
    }
    if (method !== 'status.get') {
      return pending
    }
    return pending.then((response) => {
      if (response.ok) {
        observeRemoteRuntimeHostStatusCapabilities(
          this.host.connection().hostPublicKeyB64,
          response.result
        )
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
