import WebSocket from 'ws'
import type { PairedRuntimeConnection } from './pairing/paired-runtime-connection'
import { throwIfSignalAborted } from '../concurrency/abort-signal-reason'
import type { RuntimeCapability } from './protocol/protocol-version'
import {
  formatRemoteRuntimeCloseMessage,
  sendRemoteRuntimeTokenAuth
} from './remote-runtime-client-handshake'
import { RemoteRuntimeClientError } from './remote-runtime-client-error'
import { openRemoteRuntimeWebSocket } from './requests/remote-runtime-request-websocket'
import { closeRemoteRuntimeSocket } from './remote-runtime-socket-close'
import {
  startRemoteRuntimeSocketLiveness,
  type RemoteRuntimeSocketLivenessOptions
} from './remote-runtime-socket-liveness'
import { RemoteRuntimeSubscriptionOutbound } from './requests/remote-runtime-subscription-outbound'
import { remoteRuntimeReadyError } from './requests/remote-runtime-request-frames'
import { pairedRuntimeTokenCredential } from './pairing/paired-runtime-connection'
import { openSealedFrame, SEALED_FRAME_FAILURE_MESSAGES } from './remote-runtime-sealed-frame'
import { isRemoteRuntimeBinaryFrameWithinLimit } from './remote-runtime-memory-limits'

export type RemoteRuntimePassthroughSocket = {
  /** Queues one plaintext RPC frame; false when the socket can no longer carry it. */
  send: (plaintext: string) => boolean
  /** Queues one binary frame (a relayed client's channel frame); false when it cannot be carried. */
  sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => boolean
  close: () => void
}

export type RemoteRuntimePassthroughCallbacks = {
  onText: (plaintext: string) => void
  onBinary: (bytes: Uint8Array<ArrayBufferLike>) => void
  /** Called once when an open socket ends for any reason other than `close()`. */
  onClose: (error: RemoteRuntimeClientError) => void
}

/** Relay E2EE frames for arbitrary multiplexed request IDs; subscription sockets own one ID and reject others. */
export function openRemoteRuntimePassthroughSocket(
  connection: PairedRuntimeConnection,
  clientCapabilities: readonly RuntimeCapability[],
  callbacks: RemoteRuntimePassthroughCallbacks,
  options: RemoteRuntimeSocketLivenessOptions & { timeoutMs: number; signal?: AbortSignal }
): Promise<RemoteRuntimePassthroughSocket> {
  return new Promise((resolve, reject) => {
    throwIfSignalAborted(options.signal)
    let state: 'awaiting_ready' | 'awaiting_authenticated' | 'ready' | 'ended' = 'awaiting_ready'
    const opened = openRemoteRuntimeWebSocket(connection, {
      onFrame: (_ws, frame) =>
        typeof frame === 'string' ? onTextFrame(frame) : onBinaryFrame(frame),
      onError: (_ws, error) => end(error),
      onClose: (_ws, code, reason) =>
        end(
          new RemoteRuntimeClientError(
            'remote_runtime_unavailable',
            formatRemoteRuntimeCloseMessage(code, reason)
          )
        ),
      onPong: () => liveness.noteActivity(),
      onPing: () => liveness.noteActivity()
    })
    if (!opened.ok) {
      reject(opened.error)
      return
    }
    const { socket } = opened
    const outbound = new RemoteRuntimeSubscriptionOutbound({ fail: (error) => end(error) })
    const timeout = setTimeout(
      () =>
        end(
          new RemoteRuntimeClientError(
            'runtime_timeout',
            'Timed out connecting to the remote Orca runtime.'
          )
        ),
      options.timeoutMs
    )
    const liveness = startRemoteRuntimeSocketLiveness({
      ping: () => {
        if (socket.ws.readyState !== WebSocket.OPEN) {
          return false
        }
        socket.ws.ping()
        return true
      },
      onDead: () =>
        end(
          new RemoteRuntimeClientError(
            'remote_runtime_unavailable',
            'Remote Orca runtime stopped responding; the connection was reset.'
          )
        ),
      options
    })

    const cancel = (): void => end(null)
    options.signal?.addEventListener('abort', cancel, { once: true })

    function end(error: RemoteRuntimeClientError | null): void {
      if (state === 'ended') {
        return
      }
      const wasReady = state === 'ready'
      state = 'ended'
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', cancel)
      liveness.stop()
      outbound.releaseQueues()
      outbound.retainSocketMemoryUntilClose(socket.ws)
      socket.cleanup()
      closeRemoteRuntimeSocket(socket.ws)
      if (!wasReady) {
        reject(error ?? new RemoteRuntimeClientError('remote_runtime_unavailable', 'Closed.'))
      } else if (error) {
        callbacks.onClose(error)
      }
    }

    function protocolError(message: string): RemoteRuntimeClientError {
      return new RemoteRuntimeClientError('invalid_runtime_response', message)
    }

    // Inflate compressed v2 frames so relayed server->desktop hops stay compressed without hiding JSON/stream rewriting.
    function onBinaryFrame(frame: Uint8Array<ArrayBufferLike>): void {
      liveness.noteActivity()
      if (state !== 'ready') {
        end(protocolError('Remote Orca runtime returned an unreadable binary frame.'))
        return
      }
      const opened = openSealedFrame(socket.handshake, frame)
      if (opened.kind === 'failed') {
        end(protocolError(SEALED_FRAME_FAILURE_MESSAGES[opened.failure]))
        return
      }
      if (opened.kind === 'text') {
        callbacks.onText(opened.text)
        return
      }
      callbacks.onBinary(opened.bytes)
    }

    function onTextFrame(frame: string): void {
      liveness.noteActivity()
      if (state === 'awaiting_ready') {
        const error = remoteRuntimeReadyError(socket.handshake.acceptReadyText(frame))
        if (error) {
          end(error)
          return
        }
        state = 'awaiting_authenticated'
        void sendRemoteRuntimeTokenAuth({
          handshake: socket.handshake,
          credential: pairedRuntimeTokenCredential(connection),
          clientCapabilities,
          stillAwaiting: () => state === 'awaiting_authenticated',
          send: (authFrame) => socket.ws.send(authFrame),
          fail: (error) =>
            end(
              error instanceof RemoteRuntimeClientError
                ? error
                : new RemoteRuntimeClientError('invalid_argument', String(error))
            )
        })
        return
      }
      const plaintext = socket.handshake.channel.openText(frame)
      if (plaintext === null) {
        end(protocolError('Remote Orca runtime returned an undecryptable frame.'))
        return
      }
      if (state === 'ready') {
        callbacks.onText(plaintext)
        return
      }
      const authenticated = socket.handshake.classifyAuthReply(plaintext)
      if (authenticated.kind !== 'authenticated') {
        end(
          authenticated.kind === 'rejected' && authenticated.errorCode === 'unauthorized'
            ? new RemoteRuntimeClientError(
                'unauthorized',
                'Remote Orca runtime rejected the pairing token.'
              )
            : protocolError('Remote Orca runtime returned an invalid E2EE auth frame.')
        )
        return
      }
      state = 'ready'
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', cancel)
      resolve({
        send: (plaintext) =>
          state === 'ready' && socket.ws.readyState === WebSocket.OPEN
            ? outbound.enqueueRequest(socket.ws, socket.handshake.channel.sealText(plaintext))
            : false,
        sendBinary: (bytes) => {
          if (
            state !== 'ready' ||
            socket.ws.readyState !== WebSocket.OPEN ||
            !isRemoteRuntimeBinaryFrameWithinLimit(bytes)
          ) {
            return false
          }
          const sealed = socket.handshake.channel.sealBinary(bytes)
          return outbound.enqueueBinary(
            socket.ws,
            Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength)
          )
        },
        close: () => end(null)
      })
    }
  })
}
