import { sendRemoteRuntimeHello } from '../remote-runtime-client-handshake'
import WebSocket from 'ws'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import type { PairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import {
  createRemoteRuntimeClientHandshake,
  type RemoteRuntimeClientHandshake
} from '../remote-runtime-client-framing'
import { closeRemoteRuntimeSocket } from '../remote-runtime-socket-close'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import {
  REMOTE_RUNTIME_CONNECT_TIMEOUT_MS,
  remoteRuntimeConnectFailureMessage,
  remoteRuntimeConnectOptions
} from '../remote-runtime-connect-bound'
import { REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES } from '../remote-runtime-memory-limits'
import { remoteRuntimeUnavailableError } from './remote-runtime-request-frames'
import { relayOnlyEndpointRefusal } from '../pairing/runtime-relay-endpoint'
import { readSealedFrame, type RemoteRuntimeSealedFrame } from '../remote-runtime-sealed-frame'
import { errorMessage } from '../../errors/error-message'

/** Read `ws` and `handshake` at each use: one restart before sign-in may replace both. */
export type RemoteRuntimeWebSocket = {
  readonly ws: WebSocket
  readonly handshake: PairedE2EEClientHandshake
  cleanup: () => void
}

type RemoteRuntimeWebSocketCallbacks = {
  /** The opening handshake completed and the E2EE hello was sent; once, even after a restart. */
  onOpen?: (ws: WebSocket) => void
  onClose: (ws: WebSocket, code: number, reason: Buffer) => void
  onError: (ws: WebSocket, error: RemoteRuntimeClientError) => void
  // Binary frames may carry compressed text, so readers open both kinds the same way.
  onFrame: (ws: WebSocket, frame: RemoteRuntimeSealedFrame) => void
  // Pongs and heartbeat pings expose half-open tunnels that never emit close (#7718).
  onPong?: (ws: WebSocket) => void
  onPing?: (ws: WebSocket) => void
}

/**
 * Opens one connection. If this profile proves the host speaks v2 while a legacy opening is still
 * before sign-in, the opening starts over once on v2; nothing but its hello was ever sent.
 */
export function openRemoteRuntimeWebSocket(
  connection: PairedRuntimeConnection,
  callbacks: RemoteRuntimeWebSocketCallbacks,
  // Override for connect-bound tests without waiting the production timeout.
  connectTimeoutMs = REMOTE_RUNTIME_CONNECT_TIMEOUT_MS
): { ok: true; socket: RemoteRuntimeWebSocket } | { ok: false; error: RemoteRuntimeClientError } {
  const connectBy = performance.now() + connectTimeoutMs
  const opened = createSocket(connection, connectTimeoutMs)
  if (!opened.ok) {
    return opened
  }
  const socket = { ws: opened.ws, handshake: opened.handshake, cleanup: () => detach() }
  let restarted = false
  let openReported = false
  const listen = (): (() => void) =>
    listenToSocket(socket.ws, socket.handshake, connection, startOver, {
      ...callbacks,
      onOpen: (ws) => {
        if (!openReported) {
          openReported = true
          callbacks.onOpen?.(ws)
        }
      }
    })
  let detach = listen()

  function startOver(): boolean {
    const { ws, handshake } = socket
    if (restarted || !handshake.supersededByV2()) {
      return false
    }
    restarted = true
    detach()
    closeRemoteRuntimeSocket(ws)
    // Before its hello only the connect bound limits an opening; after it, the caller's own does.
    const next = createSocket(
      connection,
      openReported ? connectTimeoutMs : Math.max(1, connectBy - performance.now())
    )
    if (next.ok) {
      socket.ws = next.ws
      socket.handshake = next.handshake
      detach = listen()
    } else {
      callbacks.onError(ws, next.error)
    }
    return true
  }

  return { ok: true, socket }
}

/** Listens to one dial; `startOver` may replace it before its hello or at the host's first answer. */
function listenToSocket(
  ws: WebSocket,
  handshake: PairedE2EEClientHandshake,
  connection: PairedRuntimeConnection,
  startOver: () => boolean,
  callbacks: RemoteRuntimeWebSocketCallbacks
): () => void {
  let cleanedUp = false
  let answered = false
  const onOpen = (): void => {
    if (!startOver() && sendRemoteRuntimeHello(ws, handshake, onError)) {
      callbacks.onOpen?.(ws)
    }
  }
  const onError = (error: Error): void => {
    callbacks.onError(
      ws,
      remoteRuntimeUnavailableError(remoteRuntimeConnectFailureMessage(error, connection.endpoint))
    )
  }
  const onClose = (code: number, reason: Buffer): void => callbacks.onClose(ws, code, reason)
  const onMessage = (data: WebSocket.RawData, isBinary: boolean): void => {
    const first = !answered
    answered = true
    if (first && startOver()) {
      return
    }
    callbacks.onFrame(ws, readSealedFrame(data, isBinary))
  }
  const onPong = (): void => callbacks.onPong?.(ws)
  const onPing = (): void => callbacks.onPing?.(ws)
  const cleanup = (): void => {
    if (cleanedUp) {
      return
    }
    cleanedUp = true
    ws.off('open', onOpen)
    ws.off('error', onError)
    ws.off('close', onClose)
    ws.off('message', onMessage)
    ws.off('pong', onPong)
    ws.off('ping', onPing)
    // Retain an error listener for late transport errors after manual close.
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.on('error', ignoreLateSocketError)
    }
  }

  ws.once('open', onOpen)
  ws.on('error', onError)
  ws.on('close', onClose)
  ws.on('message', onMessage)
  ws.on('pong', onPong)
  ws.on('ping', onPing)
  return cleanup
}

function ignoreLateSocketError(): void {}

function createSocket(
  connection: PairedRuntimeConnection,
  connectTimeoutMs?: number
):
  | { ok: true; ws: WebSocket; handshake: RemoteRuntimeClientHandshake }
  | { ok: false; error: RemoteRuntimeClientError } {
  const relayOnly = relayOnlyEndpointRefusal(connection.endpoint)
  if (relayOnly) {
    return { ok: false, error: relayOnly }
  }
  let handshake: RemoteRuntimeClientHandshake
  try {
    handshake = createRemoteRuntimeClientHandshake(connection.hostPublicKeyB64)
  } catch (error) {
    const message = errorMessage(error)
    return {
      ok: false,
      error: new RemoteRuntimeClientError(
        'invalid_argument',
        `Invalid remote pairing key: ${message}`
      )
    }
  }
  try {
    return {
      ok: true,
      // Why: no runtime frame exceeds this, so a larger one is a broken peer, not a payload to buffer.
      ws: new WebSocket(
        connection.endpoint,
        remoteRuntimeConnectOptions(
          { maxPayload: REMOTE_RUNTIME_MAX_WEBSOCKET_FRAME_BYTES },
          connectTimeoutMs
        )
      ),
      handshake
    }
  } catch (error) {
    const message = errorMessage(error)
    return {
      ok: false,
      error: new RemoteRuntimeClientError('invalid_argument', `Invalid remote endpoint: ${message}`)
    }
  }
}
