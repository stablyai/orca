import { createPairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import {
  PairedE2EEAuthenticationError,
  PairedE2EEV2PhysicalChannel
} from '../relay/client/paired-e2ee-v2-physical-channel'
import type { RelayClientPlatform } from '../relay/client/relay-client-platform'
import { RelayOuterError } from '../relay/client/relay-e2ee-link'
import type { RelayLinkLanesClient } from '../relay/client/relay-link-lanes-client'
import type {
  AuthenticatedRuntimeChannel,
  AuthenticatedRuntimeChannelEvents
} from './remote-runtime-authenticated-channel'

// How a host closes a socket whose sign-in it refused.
const UNAUTHORIZED_CLOSE_CODE = 4001
// How it answers a lane it won't open.
const NO_LANE_LEFT_CLOSE_CODE = 1013

/** One share's own handshake, key proof and sealed frames, on a lane of another share's link. */
export function signInOnLane(
  lanes: RelayLinkLanesClient,
  share: {
    connection: PairedRuntimeConnection
    relayHostId: string
    platform: RelayClientPlatform
  },
  clientCapabilities: readonly string[],
  events: Omit<AuthenticatedRuntimeChannelEvents, 'onClosed'> & {
    /** `ready`: it had signed in. */
    onFailed: (error: Error, ready: boolean) => void
  }
): { channel: AuthenticatedRuntimeChannel; start: () => void } {
  const { connection, platform, relayHostId } = share
  let state: 'connecting' | 'open' | 'closed' = 'connecting'
  let ready = false
  const socket = lanes.open({
    onMessage: (message) => void channel.handleMessage(message),
    onClose: (code, reason) => fail(new RelayOuterError(code, false, reason))
  })
  const shut = (): void => {
    state = 'closed'
    channel.dispose()
    socket.close()
  }
  const fail = (error: Error): void => {
    if (state !== 'closed') {
      shut()
      events.onFailed(error, ready)
    }
  }
  const answered = (): void => {
    events.onAnswer()
    events.onActivity?.()
  }
  const channel = new PairedE2EEV2PhysicalChannel({
    handshake: createPairedE2EEClientHandshake({
      primitives: platform.primitives,
      hostPublicKeyB64: connection.hostPublicKeyB64,
      framing: 'v2',
      transport: 'relay',
      relayHostId
    }),
    socket,
    credential: connection.credential,
    clientCapabilities,
    decodeBinary: platform.decodeBinary,
    inflateFrame: platform.inflateFrame,
    onAuthenticated: () => {
      ready = true
      events.onAnswer()
      events.onAuthenticated()
    },
    onText: (text) => {
      answered()
      events.onText(text)
    },
    onBinary: (bytes) => {
      answered()
      events.onBinary(bytes)
    },
    onError: fail
  })
  return {
    channel: {
      state: () => state,
      sendText: (text) => ready && channel.sendText(text),
      sendBinary: (bytes) => ready && channel.sendBinary(bytes),
      close: shut
    },
    start: () => {
      state = 'open'
      events.onTransportOpen()
      events.onAuthenticating()
      try {
        channel.start()
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }
}

/** The host refused the sign-in, or had no lane left: this share asks on a link of its own. */
export function isLaneRefusal(error: Error): boolean {
  return (
    error instanceof PairedE2EEAuthenticationError ||
    (error instanceof RelayOuterError &&
      (error.code === UNAUTHORIZED_CLOSE_CODE || error.code === NO_LANE_LEFT_CLOSE_CODE))
  )
}
