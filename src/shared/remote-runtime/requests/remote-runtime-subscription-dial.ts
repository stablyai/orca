import type { Socket } from 'node:net'
import WebSocket from 'ws'
import { abortSignalReason } from '../../concurrency/abort-signal-reason'
import { closeRemoteRuntimeSocket } from '../remote-runtime-socket-close'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import {
  formatRemoteRuntimeCloseMessage,
  ignoreSettledRemoteRuntimeSocketError
} from '../remote-runtime-client-handshake'
import type { RemoteRuntimeClientHandshake } from '../remote-runtime-client-framing'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import {
  remoteRuntimeConnectFailureMessage,
  remoteRuntimeConnectOptions
} from '../remote-runtime-connect-bound'
import {
  isRemoteRuntimeBinaryFrameWithinLimit,
  REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES
} from '../remote-runtime-memory-limits'
import { remoteRuntimeClientCapabilities } from '../remote-runtime-client-capabilities'
import { RemoteRuntimeSubscriptionFrameRouter } from './remote-runtime-subscription-frame-router'
import { RemoteRuntimeSubscriptionOutbound } from './remote-runtime-subscription-outbound'
import { RemoteRuntimeSubscriptionRequestChannel } from './remote-runtime-subscription-request-channel'
import {
  startRemoteRuntimeSocketLiveness,
  type RemoteRuntimeSocketLivenessMonitor
} from '../remote-runtime-socket-liveness'
import type {
  RemoteRuntimeSubscriptionOptions,
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from './remote-runtime-subscription-contract'
import { errorMessage } from '../../errors/error-message'

type DialRemoteRuntimeSubscriptionParams<TResult> = {
  connection: PairedRuntimeConnection
  handshake: RemoteRuntimeClientHandshake
  method: string
  requestId: string
  serializedRequest: string
  timeoutMs: number
  callbacks: RemoteRuntimeTransportSubscriptionCallbacks<TResult>
  options?: RemoteRuntimeSubscriptionOptions
}

export function dialRemoteRuntimeSubscription<TResult>({
  connection,
  handshake,
  method,
  requestId,
  serializedRequest,
  timeoutMs,
  callbacks,
  options
}: DialRemoteRuntimeSubscriptionParams<TResult>): Promise<RemoteRuntimeTransportSubscription> {
  return new Promise((resolve, reject) => {
    let settled = false
    let closing = false
    let terminalFailure = false
    let ws: WebSocket | null = null
    let network: Socket | undefined
    let liveness: RemoteRuntimeSocketLivenessMonitor | null = null
    const outbound = new RemoteRuntimeSubscriptionOutbound({
      memoryBudget: options?.outboundMemoryBudget,
      binaryQueue: options?.outboundQueue,
      fail: (error) => fail(error)
    })
    const requestChannel = new RemoteRuntimeSubscriptionRequestChannel({
      connection,
      channel: handshake.channel,
      resolveWritableSocket: () =>
        frameRouter.state === 'ready' && ws && ws.readyState === WebSocket.OPEN ? ws : null,
      enqueue: (socket, frame) => outbound.enqueueRequest(socket, frame),
      fail: (error) => fail(error)
    })
    const frameRouter = new RemoteRuntimeSubscriptionFrameRouter({
      handshake,
      sealAuth: () =>
        handshake.sealAuth(connection.credential, {
          clientCapabilities: remoteRuntimeClientCapabilities(options?.clientCapabilities)
        }),
      isSettled: () => terminalFailure || closing,
      serializedRequest,
      deferInitialRequest: Boolean(options?.beforeSubscribe),
      requestId,
      send: (frame) => ws?.send(frame),
      fail: (error) => fail(error),
      onAuthenticated: () => {
        if (!options?.beforeSubscribe) {
          succeed()
          return
        }
        void Promise.resolve()
          .then(() => options.beforeSubscribe!(requestChannel.send))
          .then(
            () => {
              if (!settled && !closing && !terminalFailure && ws?.readyState === WebSocket.OPEN) {
                ws.send(handshake.channel.sealText(serializedRequest))
                succeed()
              }
            },
            (error: unknown) => {
              if (settled || closing || terminalFailure) {
                return
              }
              terminalFailure = settled = true
              clearTimeout(timeout)
              requestChannel.rejectAll(
                new RemoteRuntimeClientError('remote_runtime_unavailable', String(error))
              )
              closeSocketAfterCleanup()
              reject(error)
            }
          )
      },
      resolvePendingRequest: (response) => requestChannel.resolveResponse(response),
      callbacks
    })

    const cleanupSocketListeners = (): WebSocket | null => {
      options?.signal?.removeEventListener('abort', onAbort)
      liveness?.stop()
      liveness = null
      outbound.releaseQueues()
      const socket = ws
      if (!socket) {
        outbound.releaseOrRetainSocketMemory(null)
        return null
      }
      socket.off('open', onOpen)
      socket.off('error', onError)
      socket.off('close', onClose)
      socket.off('message', onMessage)
      socket.off('pong', onLivenessSignal)
      socket.off('ping', onLivenessSignal)
      ws = null
      outbound.releaseOrRetainSocketMemory(socket)
      if (socket.readyState !== WebSocket.CLOSED) {
        socket.on('error', ignoreSettledRemoteRuntimeSocketError)
      }
      return socket
    }

    const closeSocketAfterCleanup = (): void => closeRemoteRuntimeSocket(cleanupSocketListeners())

    const timeout = setTimeout(() => {
      fail(
        new RemoteRuntimeClientError(
          'runtime_timeout',
          'Timed out waiting for the remote Orca runtime subscription to start.'
        )
      )
    }, timeoutMs)

    const close = (): void => {
      if (closing) {
        return
      }
      options?.signal?.removeEventListener('abort', onAbort)
      closing = true
      requestChannel.rejectAll(
        new RemoteRuntimeClientError(
          'remote_runtime_unavailable',
          'Remote runtime subscription closed before its request completed.'
        )
      )
      outbound.releaseQueues()
      outbound.releaseOrRetainSocketMemory(ws)
      closeRemoteRuntimeSocket(ws)
    }

    const sendBinary = (bytes: Uint8Array<ArrayBufferLike>): boolean => {
      if (
        !isRemoteRuntimeBinaryFrameWithinLimit(bytes) ||
        frameRouter.state !== 'ready' ||
        !ws ||
        ws.readyState !== WebSocket.OPEN
      ) {
        return false
      }
      const sealed = handshake.channel.sealBinary(bytes)
      return outbound.enqueueBinary(
        ws,
        Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength)
      )
    }

    const succeed = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      resolve({
        requestId,
        close,
        sendBinary,
        bytesReceived: () => network?.bytesRead,
        sendRequest: requestChannel.send
      })
    }

    const fail = (error: RemoteRuntimeClientError): void => {
      if (terminalFailure || closing) {
        return
      }
      terminalFailure = true
      requestChannel.rejectAll(error)
      if (!settled) {
        settled = true
        clearTimeout(timeout)
        closeSocketAfterCleanup()
        reject(error)
        return
      }
      callbacks.onError(error)
      closeSocketAfterCleanup()
      callbacks.onClose?.()
    }

    const onAbort = (): void => {
      if (settled) {
        close()
      } else {
        closing = settled = true
        clearTimeout(timeout)
        requestChannel.rejectAll(new RemoteRuntimeClientError('request_aborted', 'Aborted.'))
        closeSocketAfterCleanup()
        reject(abortSignalReason(options!.signal!))
      }
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true })
    if (options?.signal?.aborted) {
      onAbort()
      return
    }
    const perMessageDeflate = method === 'browser.screencast' ? false : options?.perMessageDeflate
    const connectOptions = remoteRuntimeConnectOptions(
      {
        maxPayload: REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES,
        ...(perMessageDeflate !== undefined ? { perMessageDeflate } : {})
      },
      options?.connectTimeoutMs
    )
    try {
      ws = new WebSocket(connection.endpoint, connectOptions)
    } catch (error) {
      const message = errorMessage(error)
      fail(new RemoteRuntimeClientError('invalid_argument', `Invalid remote endpoint: ${message}`))
      return
    }

    function onOpen(): void {
      ws?.send(handshake.helloText())
    }

    function onError(error: Error): void {
      fail(
        new RemoteRuntimeClientError(
          'remote_runtime_unavailable',
          remoteRuntimeConnectFailureMessage(error, connection.endpoint)
        )
      )
    }

    function onClose(code: number, reason: Buffer): void {
      clearTimeout(timeout)
      cleanupSocketListeners()
      const closeError = new RemoteRuntimeClientError(
        'remote_runtime_unavailable',
        formatRemoteRuntimeCloseMessage(code, reason),
        { closeCode: code }
      )
      requestChannel.rejectAll(closeError)
      if (!settled) {
        settled = true
        reject(closeError)
        return
      }
      callbacks.onClose?.(code, reason.toString())
    }

    function onMessage(data: WebSocket.RawData, isBinary: boolean): void {
      if (closing) {
        return
      }
      liveness?.noteActivity()
      frameRouter.handleFrame(data, isBinary)
    }

    function onLivenessSignal(): void {
      liveness?.noteActivity()
    }

    ws.once('upgrade', (response) => (network = response.socket))
    ws.once('open', onOpen)
    ws.once('error', onError)
    ws.on('close', onClose)
    ws.on('message', onMessage)
    ws.on('pong', onLivenessSignal)
    ws.on('ping', onLivenessSignal)

    const monitoredWs = ws
    liveness = startRemoteRuntimeSocketLiveness({
      ping: () => {
        if (monitoredWs.readyState !== WebSocket.OPEN) {
          return false
        }
        monitoredWs.ping()
        return true
      },
      onDead: () => {
        fail(
          new RemoteRuntimeClientError(
            'remote_runtime_unavailable',
            'Remote Orca runtime stopped responding; the stream connection was reset.'
          )
        )
        try {
          monitoredWs.terminate()
        } catch {
          // Best-effort terminate; the subscription is already settled.
        }
      },
      options
    })
  })
}
