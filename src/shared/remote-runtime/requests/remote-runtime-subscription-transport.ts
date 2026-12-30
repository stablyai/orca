import { randomUUID } from 'node:crypto'
import { throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import {
  pairedRuntimeConnectionToken,
  type PairedRuntimeConnection
} from '../pairing/paired-runtime-connection'
import { createRemoteRuntimeClientHandshake } from '../remote-runtime-client-framing'
import { serializeRemoteRuntimeRpcRequest } from '../remote-runtime-memory-limits'
import { remoteRuntimeClientCapabilities } from '../remote-runtime-client-capabilities'
import {
  dialRemoteRuntimeSubscription,
  subscriptionStartTimeoutError
} from './remote-runtime-subscription-dial'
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
  const seenRefusals = new Set<'older-host' | 'cipher-fallback' | 'v2-latched'>()
  for (let attempt = 0; ; attempt += 1) {
    const handshake = createRemoteRuntimeClientHandshake(connection.hostPublicKeyB64, {
      probeV2: true
    })
    const retryDeadlineMs = attempt > 0 ? deadline : undefined
    const attemptTimeoutMs =
      retryDeadlineMs !== undefined ? Math.ceil(retryDeadlineMs - performance.now()) : timeoutMs
    if (retryDeadlineMs !== undefined && attemptTimeoutMs <= 0) {
      throw subscriptionStartTimeoutError()
    }
    try {
      return await dialRemoteRuntimeSubscription({
        connection,
        handshake,
        method,
        requestId,
        serializedRequest,
        timeoutMs: attemptTimeoutMs,
        retryDeadlineMs,
        callbacks,
        options
      })
    } catch (error) {
      const refusal = options?.signal?.aborted ? null : handshake.v2Refusal(error)
      if (!refusal || refusal === 'latched-host' || seenRefusals.has(refusal)) {
        throw error
      }
      if (deadline - performance.now() <= 0) {
        throw subscriptionStartTimeoutError()
      }
      seenRefusals.add(refusal)
      if (refusal === 'v2-latched') {
        // Do not re-enter older-host fallback after replacing a superseded legacy dial with v2.
        seenRefusals.add('older-host')
      }
    }
  }
}
