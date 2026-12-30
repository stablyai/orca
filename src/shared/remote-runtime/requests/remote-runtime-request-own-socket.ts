import type { Socket } from 'node:net'
import WebSocket from 'ws'
import { abortSignalReason, throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import type { RuntimeCapability } from '../protocol/protocol-version'
import { remoteRuntimeClientCapabilities } from '../remote-runtime-client-capabilities'
import {
  formatRemoteRuntimeCloseMessage,
  ignoreSettledRemoteRuntimeSocketError
} from '../remote-runtime-client-handshake'
import {
  withRemoteRuntimeFramingFallback,
  type RemoteRuntimeClientHandshake
} from '../remote-runtime-client-framing'
import {
  RemoteRuntimeClientError,
  withRemoteRuntimeRequestUnsent,
  type RemoteRuntimeSocketFailure
} from '../remote-runtime-client-error'
import {
  isRemoteRuntimeConnectTimeout,
  remoteRuntimeConnectFailureMessage,
  remoteRuntimeConnectOptions
} from '../remote-runtime-connect-bound'
import { REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES } from '../remote-runtime-memory-limits'
import {
  releaseRemoteRuntimePreparedRequest,
  takeRemoteRuntimePreparedRequest
} from './remote-runtime-prepared-request-admission'
import { readSealedFrame } from '../remote-runtime-sealed-frame'
import { startRemoteRuntimeRequestSocketLiveness } from './remote-runtime-request-socket-liveness'
import { RemoteRuntimeRequestResponseRouter } from './remote-runtime-request-response-router'
import {
  remoteRuntimeTimeoutError,
  toRemoteRuntimeHandshakeError
} from './remote-runtime-request-frames'
import {
  prepareRuntimeSocketRequest,
  prepareCurrentRuntimeRequest
} from './remote-runtime-request-preparation'
import type {
  RuntimeRequestPreparation,
  RuntimeRequestGuard,
  RuntimeRequestSelection,
  RuntimeOrchestrationEnvelope,
  RuntimeRpcResponse
} from '../rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import { isSafeTimerDelayMs, MAX_TIMER_DELAY_MS } from '../../concurrency/timer-delay'
import { errorMessage } from '../../errors/error-message'

type LatchedHostCheck =
  | RemoteRuntimeClientHandshake
  | { handshake: RemoteRuntimeClientHandshake; deadline: number }

function socketFailureOf(error: Error, connected: boolean): RemoteRuntimeSocketFailure {
  if (connected) {
    return 'connection_lost'
  }
  if (isRemoteRuntimeConnectTimeout(error)) {
    return 'connect_timeout'
  }
  return 'code' in error && error.code === 'ECONNREFUSED' ? 'connect_refused' : 'connect_dropped'
}

/** One call on a socket of its own: dial, E2EE, auth, the call, close. */
export async function sendRemoteRuntimeRequestOnOwnSocket<TResult>(
  connection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  envelope?: RuntimeOrchestrationEnvelope,
  validateStatus?: (response: RuntimeRpcResponse<RuntimeStatus>) => void,
  signal?: AbortSignal,
  clientCapabilities: readonly RuntimeCapability[] = [],
  requestSelection?: RuntimeRequestSelection,
  prepareRequest?: RuntimeRequestPreparation,
  // Internal: the framing fallback's legacy status check on a latched host uses exactly this dial.
  latchedHostCheck?: LatchedHostCheck,
  prepareGuard?: RuntimeRequestGuard,
  /** Replaces timeoutMs once the host authenticates, so only a reachable host gets a long reply wait. */
  responseTimeoutMs?: number,
  onResponseDeadline?: (deadlineMs: number) => void,
  onDispatched?: () => void
): Promise<RuntimeRpcResponse<TResult>> {
  throwIfSignalAborted(signal)
  if (!isSafeTimerDelayMs(timeoutMs) || !isSafeTimerDelayMs(responseTimeoutMs ?? timeoutMs)) {
    throw new RemoteRuntimeClientError(
      'invalid_argument',
      `Runtime request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms.`
    )
  }
  // Why a redial is safe: nothing but the handshake is sent before the host authenticates us.
  const dialDeadline = resolveDialDeadline(latchedHostCheck, timeoutMs)
  const { requestId, statusRequestId, serializedStatusRequest, prepare, pendingRequest } =
    prepareRuntimeSocketRequest(
      connection,
      method,
      params,
      envelope,
      prepareRequest,
      Boolean(validateStatus),
      Boolean(requestSelection)
    )
  let attemptCount = 0
  const attempt = (handshake: RemoteRuntimeClientHandshake) => {
    const enforceDeadline = attemptCount++ > 0 || Boolean(latchedHostCheck)
    const remainingTimeoutMs = enforceDeadline ? dialDeadline - performance.now() : timeoutMs
    if (enforceDeadline && remainingTimeoutMs <= 0) {
      return Promise.reject(dialAttemptExpiredError())
    }
    return new Promise<RuntimeRpcResponse<TResult>>((resolve, reject) => {
      let settled = false
      let ws: WebSocket | null = null
      let network: Socket | undefined
      let stopLiveness = (): void => {}
      let router: RemoteRuntimeRequestResponseRouter<TResult>
      // Only writing the requested frame puts this call in flight, never the handshake or status preflight.
      let requestSent = false

      const cleanupSocketListeners = (): void => {
        signal?.removeEventListener('abort', onAbort)
        const socket = ws
        if (!socket) {
          return
        }
        socket.off('open', onOpen)
        socket.off('error', onError)
        socket.off('close', onClose)
        socket.off('message', onMessage)
        if (socket.readyState !== WebSocket.CLOSED) {
          socket.on('error', ignoreSettledRemoteRuntimeSocketError)
        }
      }

      let phaseTimeoutMs = remainingTimeoutMs
      let deadline = enforceDeadline ? dialDeadline : performance.now() + remainingTimeoutMs
      let timeout = setTimeout(onTimeout, remainingTimeoutMs)

      /** Any transport failure or timeout before the requested frame leaves marks it unsent. */
      function failUnanswered(
        code: string,
        message: string,
        how?: { closeCode?: number; socketFailure?: RemoteRuntimeSocketFailure }
      ): void {
        const { pairingStage } = router
        const data = requestSent ? undefined : { requestSent: false }
        finishError(new RemoteRuntimeClientError(code, message, { pairingStage, ...how, data }))
      }

      const failUnavailable = (
        message: string,
        how: { closeCode: number } | { socketFailure: RemoteRuntimeSocketFailure }
      ): void => failUnanswered('remote_runtime_unavailable', message, how)

      function onTimeout(): void {
        failUnanswered(
          'runtime_timeout',
          'Timed out waiting for the remote Orca runtime to respond.'
        )
      }

      function onAbort(): void {
        finishError(abortSignalReason(signal!))
      }

      function refreshTimeout(): void {
        deadline = performance.now() + phaseTimeoutMs
        const refreshableTimeout = timeout as { refresh?: () => void }
        if (typeof refreshableTimeout.refresh === 'function') {
          refreshableTimeout.refresh()
          return
        }
        clearTimeout(timeout)
        timeout = setTimeout(onTimeout, phaseTimeoutMs)
      }

      // Timeout.refresh() keeps the old delay, so a new phase budget needs a new timer.
      function startResponseWait(): void {
        if (responseTimeoutMs !== undefined) {
          phaseTimeoutMs = responseTimeoutMs
          deadline = performance.now() + phaseTimeoutMs
          clearTimeout(timeout)
          timeout = setTimeout(onTimeout, phaseTimeoutMs)
        }
      }

      const finish = (
        result: { ok: true; response: RuntimeRpcResponse<TResult> } | { ok: false; error: Error }
      ): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        stopLiveness()
        try {
          cleanupSocketListeners()
          void (result.ok ? ws?.close() : ws?.terminate())
        } catch {
          // ignore best-effort close
        }
        if (result.ok === false) {
          reject(result.error)
        } else {
          resolve(result.response)
        }
      }

      const finishError = (error: Error): void => finish({ ok: false, error })
      const finishResponse = (response: RuntimeRpcResponse<TResult>): void =>
        finish({ ok: true, response })

      let preparingSend = false
      function sendRequestedRpc(status?: unknown): void {
        if (settled || preparingSend) {
          return
        }
        preparingSend = true
        void sendPreparedRpc(status)
      }

      async function sendPreparedRpc(status?: unknown): Promise<void> {
        try {
          startResponseWait()
          onResponseDeadline?.(deadline)
          if (requestSelection) {
            const selectedParams = requestSelection.paramsForStatus(status)
            releaseRemoteRuntimePreparedRequest(pendingRequest)
            pendingRequest.preparedRequest = prepare(selectedParams)
          }
          await prepareCurrentRuntimeRequest({
            connection,
            guard: prepareGuard,
            current: () => !settled && !signal?.aborted && ws?.readyState === WebSocket.OPEN,
            deadline,
            expire: onTimeout,
            consume: () => {
              const request = takeRemoteRuntimePreparedRequest(pendingRequest)
              if (request === null) {
                throw new RemoteRuntimeClientError(
                  'remote_runtime_unavailable',
                  'Remote Orca runtime request was released before it could be sent.',
                  { pairingStage: router.pairingStage, data: { requestSent: false } }
                )
              }
              const frame = handshake.channel.sealText(request)
              requestSelection?.onDispatch?.()
              requestSent = true
              ws?.send(frame)
              onDispatched?.()
            }
          })
        } catch (error) {
          finishError(error instanceof Error ? error : new Error(String(error)))
        }
      }

      router = new RemoteRuntimeRequestResponseRouter({
        handshake,
        sealAuth: () =>
          handshake.sealAuth(connection.credential, {
            clientCapabilities: remoteRuntimeClientCapabilities(clientCapabilities)
          }),
        isSettled: () => settled,
        serializedStatusRequest,
        requestId,
        statusRequestId,
        validateStatus,
        send: (frame) => ws?.readyState === WebSocket.OPEN && ws.send(frame),
        sendRequestedRpc,
        refreshTimeout,
        finishError: (error) =>
          finishError(requestSent ? error : withRemoteRuntimeRequestUnsent(error)),
        finishResponse
      })

      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        onAbort()
        return
      }

      const dial = (): void => {
        if (settled || signal?.aborted) {
          return
        }
        if (enforceDeadline && dialDeadline - performance.now() <= 0) {
          return finishError(dialAttemptExpiredError())
        }
        try {
          ws = new WebSocket(
            connection.endpoint,
            remoteRuntimeConnectOptions({ maxPayload: REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES })
          )
        } catch (error) {
          const message = errorMessage(error)
          return finishError(
            new RemoteRuntimeClientError('invalid_argument', `Invalid remote endpoint: ${message}`)
          )
        }
        ws!.once('upgrade', (response) => (network = response.socket))
        ws!.once('open', onOpen)
        ws!.once('error', onError)
        ws!.on('close', onClose)
        ws!.on('message', onMessage)
      }
      if (prepareGuard) {
        const prepareDial = (): Promise<void> =>
          prepareCurrentRuntimeRequest({
            connection,
            guard: prepareGuard,
            current: () => !settled && !signal?.aborted,
            deadline,
            expire: onTimeout,
            consume: dial
          })
        void prepareDial().catch((error: unknown) =>
          finishError(error instanceof Error ? error : new Error(String(error)))
        )
      } else {
        dial()
      }

      function onOpen(): void {
        stopLiveness = startRemoteRuntimeRequestSocketLiveness(ws!, network, () =>
          failUnavailable('Remote Orca runtime stopped responding; the connection was reset.', {
            socketFailure: 'host_silent'
          })
        )
        try {
          ws?.send(handshake.helloText())
        } catch (error) {
          const err = toRemoteRuntimeHandshakeError(error, { pairingStage: router.pairingStage })
          finishError(withRemoteRuntimeRequestUnsent(err))
        }
      }

      function onError(error: Error): void {
        failUnavailable(remoteRuntimeConnectFailureMessage(error, connection.endpoint), {
          socketFailure: socketFailureOf(error, network !== undefined)
        })
      }

      function onClose(code: number, reason: Buffer): void {
        failUnavailable(formatRemoteRuntimeCloseMessage(code, reason), { closeCode: code })
      }

      function onMessage(data: WebSocket.RawData, isBinary: boolean): void {
        if (settled) {
          return
        }
        router.handleFrame(readSealedFrame(data, isBinary))
      }
    })
  }
  const dialed = latchedHostCheck
    ? attempt('handshake' in latchedHostCheck ? latchedHostCheck.handshake : latchedHostCheck)
    : withRemoteRuntimeFramingFallback(connection.hostPublicKeyB64, {
        attempt,
        signal,
        readStatus: (handshake) => {
          const remainingMs = dialDeadline - performance.now()
          if (remainingMs <= 0) {
            return Promise.reject(dialAttemptExpiredError())
          }
          return sendRemoteRuntimeRequestOnOwnSocket<RuntimeStatus>(
            connection,
            'status.get',
            undefined,
            Math.max(0, Math.floor(remainingMs)),
            undefined,
            undefined,
            signal,
            clientCapabilities,
            undefined,
            undefined,
            { handshake, deadline: dialDeadline }
          )
        }
      })
  return await dialed.finally(() => releaseRemoteRuntimePreparedRequest(pendingRequest))
}

const resolveDialDeadline = (check: LatchedHostCheck | undefined, timeoutMs: number): number =>
  check && 'deadline' in check ? check.deadline : performance.now() + timeoutMs

const dialAttemptExpiredError = (): RemoteRuntimeClientError =>
  remoteRuntimeTimeoutError(undefined, { pairingStage: 'connect', data: { requestSent: false } })
