import { randomUUID } from 'node:crypto'
import { throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import {
  pairedRuntimeConnectionToken,
  type PairedRuntimeConnection
} from '../pairing/paired-runtime-connection'
import { createRemoteRuntimeClientHandshake } from '../remote-runtime-client-framing'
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
    return await oneLink.subscribe(method, params, timeoutMs, callbacks, options?.signal, {
      binaryChannel: true,
      channelCapabilities: remoteRuntimeClientCapabilities(options?.clientCapabilities),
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
      const refusal = handshake.v2Refusal(error)
      if (
        retried ||
        options?.signal?.aborted ||
        (refusal !== 'cipher-fallback' && refusal !== 'proven-since') ||
        deadline - performance.now() <= 0
      ) {
        throw error
      }
    }
  }
}
