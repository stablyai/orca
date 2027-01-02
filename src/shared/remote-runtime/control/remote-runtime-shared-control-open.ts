import { prepareOpenRefusal } from './remote-runtime-shared-control-hold'
import { errorMessage } from '#shared/errors/error-message'
import { runWithRemoteRuntimeOneLinksWithheld } from './remote-runtime-one-link'
import type {
  RemoteRuntimeSharedControlConnectionOptions,
  SharedControlSocketCloseCause
} from './remote-runtime-shared-control-types'
import type WebSocket from 'ws'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import {
  isOrcadIdleStopClose,
  isTerminalsEndedClose,
  ORCAD_IDLE_STOP_CLOSE_CODE,
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  RUNTIME_IDLE_STOPPED_MESSAGE
} from '../orcad-lifecycle/orcad-idle-stop-signal'
import {
  openRemoteRuntimeWebSocket,
  type RemoteRuntimeWebSocket
} from '../requests/remote-runtime-request-websocket'
import { formatSharedControlCloseMessage } from './remote-runtime-shared-control-protocol'
import {
  startRemoteRuntimeSocketLiveness,
  type RemoteRuntimeSocketLivenessOptions
} from '../remote-runtime-socket-liveness'
import type { RemoteRuntimeSealedFrame } from '../remote-runtime-sealed-frame'
import type {
  AuthenticatedRuntimeChannelEvents,
  AuthenticatedRuntimeChannelOpener
} from './remote-runtime-authenticated-channel'

export function openSharedControlSocket(
  connection: PairedRuntimeConnection,
  callbacks: {
    getCurrentSocket: () => WebSocket | null
    /** The current socket closed, errored or went silent; `close` is set for a close frame only. */
    onSocketClosed: (
      error: RemoteRuntimeClientError,
      cause: SharedControlSocketCloseCause,
      close?: { code: number; reason: string }
    ) => void
    /** The current socket finished its opening handshake. */
    onOpened: () => void
    onFrame: (frame: RemoteRuntimeSealedFrame) => void
    /** Any inbound frame, ping or pong on the current socket. */
    onActivity?: () => void
    // Half-open tunnels never emit close; liveness must trigger the close/reconnect path (#7718).
    liveness?: {
      options?: RemoteRuntimeSocketLivenessOptions
      onRoundTrip?: (rttMs: number) => void
    }
  }
): { ok: true; socket: RemoteRuntimeWebSocket } | { ok: false; error: RemoteRuntimeClientError } {
  let noteLiveness: () => void = () => {}
  let notePong: () => void = () => {}
  const noteActivity = (): void => {
    noteLiveness()
    callbacks.onActivity?.()
  }
  const opened = openRemoteRuntimeWebSocket(connection, {
    onOpen: (ws) => {
      if (callbacks.getCurrentSocket() === ws) {
        callbacks.onOpened()
      }
    },
    onClose: (ws, code, reason) => {
      if (callbacks.getCurrentSocket() === ws) {
        callbacks.onSocketClosed(
          // Pending requests fail with this code, which tells callers they were never dispatched.
          code === ORCAD_IDLE_STOP_CLOSE_CODE
            ? new RemoteRuntimeClientError(
                RUNTIME_IDLE_STOPPED_ERROR_CODE,
                RUNTIME_IDLE_STOPPED_MESSAGE
              )
            : remoteRuntimeUnavailableError(formatSharedControlCloseMessage(code, reason)),
          'socket_close',
          { code, reason: reason.toString() }
        )
      }
    },
    onError: (ws, error) => {
      if (callbacks.getCurrentSocket() === ws) {
        const cause = error.code === 'invalid_runtime_response' ? 'protocol_error' : 'socket_error'
        callbacks.onSocketClosed(error, cause)
      }
    },
    onFrame: (ws, frame) => {
      if (callbacks.getCurrentSocket() === ws) {
        noteActivity()
        callbacks.onFrame(frame)
      }
    },
    onPong: (ws) => {
      if (callbacks.getCurrentSocket() === ws) {
        notePong()
        callbacks.onActivity?.()
      }
    },
    onPing: (ws) => {
      if (callbacks.getCurrentSocket() === ws) {
        noteActivity()
      }
    }
  })
  if (!opened.ok || !callbacks.liveness) {
    return opened
  }

  const { socket } = opened
  const liveness = callbacks.liveness
  const monitor = startRemoteRuntimeSocketLiveness({
    ping: () => {
      if (socket.ws.readyState !== 1) {
        return false
      }
      socket.ws.ping()
      return true
    },
    onDead: (cause) => {
      if (callbacks.getCurrentSocket() !== socket.ws) {
        return
      }
      try {
        // Why: close() on a half-open socket can hang for the OS TCP timeout.
        socket.ws.terminate()
      } catch {
        // Best-effort terminate; the dead callback resets connection state.
      }
      callbacks.onSocketClosed(
        remoteRuntimeUnavailableError(
          'Remote Orca runtime stopped responding; resetting the control connection.'
        ),
        cause
      )
    },
    onRoundTrip: liveness.onRoundTrip,
    options: liveness.options
  })
  noteLiveness = monitor.noteActivity
  notePong = monitor.notePong

  return {
    ok: true,
    socket: {
      get ws() {
        return socket.ws
      },
      get handshake() {
        return socket.handshake
      },
      cleanup: () => {
        monitor.stop()
        socket.cleanup()
      }
    }
  }
}

async function prepareSharedControlTransport(
  options: Pick<RemoteRuntimeSharedControlConnectionOptions, 'prepareTransport'>
): Promise<RemoteRuntimeClientError | null> {
  try {
    // Its identity check goes over the rebuilt transport, not the connection still waiting on it.
    await runWithRemoteRuntimeOneLinksWithheld(async () => await options.prepareTransport?.())
    return null
  } catch (error) {
    return remoteRuntimeUnavailableError(errorMessage(error))
  }
}

/** Preparation and channel installation share the generation that admitted the open. */
export async function openPreparedSharedControlChannel(
  options: RemoteRuntimeSharedControlConnectionOptions,
  args: {
    current: () => boolean
    prepared: () => void
    hasDemand: () => boolean
    refuse: (error: RemoteRuntimeClientError) => void
    opener: AuthenticatedRuntimeChannelOpener
    events: AuthenticatedRuntimeChannelEvents
    accept: (opened: ReturnType<AuthenticatedRuntimeChannelOpener>) => void
  }
): Promise<void> {
  const refusal = await prepareOpenRefusal(false, options)
  if (!args.current()) {
    return
  }
  if (!args.hasDemand()) {
    args.prepared()
    return
  }
  // Still opening, so a concurrent open joins this preparation instead of dialling around it.
  const unreachable = refusal() ? null : await prepareSharedControlTransport(options)
  if (!args.current()) {
    return
  }
  // Dialled even if its callers gave up meanwhile: this open replaced the standing retry.
  args.prepared()
  const error = refusal()
  if (error) {
    args.refuse(error)
    return
  }
  if (unreachable) {
    // Closes like a failed dial, so the reconnect schedule retries the preparation too.
    args.accept({ ok: false, error: unreachable })
    return
  }
  const { onClosed } = args.events
  args.accept(
    args.opener({
      ...args.events,
      onClosed: (error, cause, close) => {
        // Before the close is handled, so the retry it schedules already sees the hold. A 1012
        // "orcad stopping" is the same idle stop with a request still running: its requests fail
        // as possibly run (above), but the host is held down all the same.
        if (isOrcadIdleStopClose(close?.code, close?.reason)) {
          options.onIdleStop?.(isTerminalsEndedClose(close?.code, close?.reason))
        }
        onClosed(error, cause, close)
      }
    })
  )
}
