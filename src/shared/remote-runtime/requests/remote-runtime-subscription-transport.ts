import { randomUUID } from 'node:crypto'
import { throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import {
  pairedRuntimeConnectionToken,
  type PairedRuntimeConnection
} from '../pairing/paired-runtime-connection'
import { createRemoteRuntimeClientHandshake } from '../remote-runtime-client-framing'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { serializeRemoteRuntimeRpcRequest } from '../remote-runtime-memory-limits'
import { remoteRuntimeClientCapabilities } from '../remote-runtime-client-capabilities'
import { dialRemoteRuntimeSubscription } from './remote-runtime-subscription-dial'
import type {
  RemoteRuntimeSubscriptionOptions,
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from './remote-runtime-subscription-contract'
import * as oneLinks from '../control/remote-runtime-one-link'

export async function subscribeRemoteRuntimeTransport<TResult>(
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  callbacks: RemoteRuntimeTransportSubscriptionCallbacks<TResult>,
  options?: RemoteRuntimeSubscriptionOptions
): Promise<RemoteRuntimeTransportSubscription> {
  throwIfSignalAborted(options?.signal)
  const oneLink = oneLinks.remoteRuntimeOneLinkFor(connection)
  if (oneLink) {
    let preflightGeneration: number | null = null
    if (options?.beforeSubscribe) {
      await options.beforeSubscribe((preflightMethod, preflightParams, preflightTimeoutMs) =>
        oneLink.request(
          preflightMethod,
          preflightParams,
          preflightTimeoutMs,
          undefined,
          options.signal,
          {
            beforeSend: () => {
              const current = oneLink.socketGeneration.peek()
              if (preflightGeneration !== null && current !== preflightGeneration) {
                throw new RemoteRuntimeClientError(
                  'remote_runtime_unavailable',
                  'Remote Orca runtime reconnected during subscription preflight.'
                )
              }
              preflightGeneration = current
            }
          }
        )
      )
    }
    return await oneLink.subscribe(method, params, timeoutMs, callbacks, options?.signal, {
      binaryChannel: true,
      channelCapabilities: remoteRuntimeClientCapabilities(options?.clientCapabilities),
      ...(options?.envelope?.executionHost
        ? { executionHost: options.envelope.executionHost }
        : {}),
      ...(preflightGeneration !== null
        ? {
            beforeSend: () => {
              if (oneLink.socketGeneration.peek() !== preflightGeneration) {
                throw new RemoteRuntimeClientError(
                  'remote_runtime_unavailable',
                  'Remote Orca runtime reconnected before subscription started.'
                )
              }
            }
          }
        : {}),
      idlePassive: options?.idlePassive
    })
  }
  oneLinks.refuseRelayOnlyHostWithoutLink(connection)
  const requestId = randomUUID()
  const serializedRequest = serializeRemoteRuntimeRpcRequest({
    requestId,
    deviceToken: pairedRuntimeConnectionToken(connection),
    method,
    params,
    envelope: options?.envelope,
    idlePassive: options?.idlePassive
  })
  const deadline = performance.now() + timeoutMs
  for (let retried = false; ; retried = true) {
    const handshake = createRemoteRuntimeClientHandshake(connection.hostPublicKeyB64)
    const attemptTimeoutMs = retried ? Math.ceil(deadline - performance.now()) : timeoutMs
    try {
      return await dialRemoteRuntimeSubscription({
        connection,
        handshake,
        method,
        requestId,
        serializedRequest,
        timeoutMs: attemptTimeoutMs,
        callbacks,
        options
      })
    } catch (error) {
      if (
        retried ||
        options?.signal?.aborted ||
        handshake.v2Refusal(error) !== 'cipher-fallback' ||
        deadline - performance.now() <= 0
      ) {
        throw error
      }
    }
  }
}
