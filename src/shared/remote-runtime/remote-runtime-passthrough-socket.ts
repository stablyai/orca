import WebSocket from 'ws'
import type { PairedRuntimeConnection } from './pairing/paired-runtime-connection'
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
  options: RemoteRuntimeSocketLivenessOptions & { timeoutMs: number }
): Promise<RemoteRuntimePassthroughSocket> {
  return new Promise((resolve, reject) => {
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
    const { ws, handshake, cleanup } = opened.socket
    const outbound = new RemoteRuntimeSubscriptionOutbound({ fail: (error) => end(error) })
    const timeout = setTimeout(
      () =>
        end(
          new RemoteRuntimeClientError(
            'runtime_timeout',
            'Timed out connecting to the remote Quibo runtime.'
          )
        ),
      options.timeoutMs
    )
    const liveness = startRemoteRuntimeSocketLiveness({
      ping: () => {
        if (ws.readyState !== WebSocket.OPEN) {
          return false
        }
        ws.ping()
        return true
      },
      onDead: () =>
        end(
          new RemoteRuntimeClientError(
            'remote_runtime_unavailable',
            'Remote Quibo runtime stopped responding; the connection was reset.'
          )
        ),
      options
    })

    function end(error: RemoteRuntimeClientError | null): void {
      if (state === 'ended') {
        return
      }
      const wasReady = state === 'ready'
      state = 'ended'
      clearTimeout(timeout)
      liveness.stop()
      outbound.releaseQueues()
      outbound.retainSocketMemoryUntilClose(ws)
      cleanup()
      closeRemoteRuntimeSocket(ws)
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
        end(protocolError('Remote Quibo runtime returned an unreadable binary frame.'))
        return
      }
      const opened = openSealedFrame(handshake, frame)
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
        const error = remoteRuntimeReadyError(handshake.acceptReadyText(frame))
        if (error) {
          end(error)
          return
        }
        state = 'awaiting_authenticated'
        void sendRemoteRuntimeTokenAuth({
          handshake,
          credential: pairedRuntimeTokenCredential(connection),
          clientCapabilities,
          stillAwaiting: () => state === 'awaiting_authenticated',
          send: (authFrame) => ws.send(authFrame),
          fail: (error) =>
            end(
              error instanceof RemoteRuntimeClientError
                ? error
                : new RemoteRuntimeClientError('invalid_argument', String(error))
            )
        })
        return
      }
      const plaintext = handshake.channel.openText(frame)
      if (plaintext === null) {
        end(protocolError('Remote Quibo runtime returned an undecryptable frame.'))
        return
      }
      if (state === 'ready') {
        callbacks.onText(plaintext)
        return
      }
      const authenticated = handshake.classifyAuthReply(plaintext)
      if (authenticated.kind !== 'authenticated') {
        end(
          authenticated.kind === 'rejected' && authenticated.errorCode === 'unauthorized'
            ? new RemoteRuntimeClientError(
                'unauthorized',
                'Remote Quibo runtime rejected the pairing token.'
              )
            : protocolError('Remote Quibo runtime returned an invalid E2EE auth frame.')
        )
        return
      }
      state = 'ready'
      clearTimeout(timeout)
      resolve({
        send: (plaintext) =>
          state === 'ready' && ws.readyState === WebSocket.OPEN
            ? outbound.enqueueRequest(ws, handshake.channel.sealText(plaintext))
            : false,
        sendBinary: (bytes) => {
          if (
            state !== 'ready' ||
            ws.readyState !== WebSocket.OPEN ||
            !isRemoteRuntimeBinaryFrameWithinLimit(bytes)
          ) {
            return false
          }
          const sealed = handshake.channel.sealBinary(bytes)
          return outbound.enqueueBinary(
            ws,
            Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength)
          )
        },
        close: () => end(null)
      })
    }
  })
}
