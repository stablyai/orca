import { runEachDespiteErrors } from '../../errors/run-each-despite-errors'
import { unrefTimer } from '../../timers/unref-timer'
import { createPairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import { PAIRED_E2EE_HANDSHAKE_DEADLINE_MS } from '../e2ee/paired-e2ee-handshake-deadline'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import { LINK_LANES_OFF_REASON, RELAY_LINK_LANES_CAPABILITY } from '../protocol/relay-link-lanes'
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

/** Whether a host's `status.get` answer says it takes lanes. */
export function listsLanes(status: unknown): boolean {
  return (
    typeof status === 'object' &&
    status !== null &&
    'capabilities' in status &&
    Array.isArray(status.capabilities) &&
    status.capabilities.includes(RELAY_LINK_LANES_CAPABILITY)
  )
}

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
    onClose: (code, reason) => {
      const hear = (): void =>
        runEachDespiteErrors([new RelayOuterError(code, false, reason)], fail)
      // Opening the lane can itself overflow the link, before anything below is there to fail.
      if (state === 'connecting') {
        queueMicrotask(hear)
      } else {
        hear()
      }
    }
  })
  let deadline: ReturnType<typeof setTimeout> | undefined
  const shut = (): void => {
    state = 'closed'
    clearTimeout(deadline)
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
      clearTimeout(deadline)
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
      sendText: (text) => ready && state === 'open' && channel.sendText(text),
      sendBinary: (bytes) => ready && state === 'open' && channel.sendBinary(bytes),
      close: shut
    },
    start: () => {
      state = 'open'
      // A host that stopped taking lanes just before this one says nothing: a link of its own, then.
      deadline = setTimeout(
        () => fail(new RelayOuterError(NO_LANE_LEFT_CLOSE_CODE, false, 'no answer')),
        PAIRED_E2EE_HANDSHAKE_DEADLINE_MS
      )
      unrefTimer(deadline)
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

/** The host takes lanes no more, this one or any: each share asks on a link of its own. */
export function lanesTurnedOff(error: Error): boolean {
  return (
    error instanceof RelayOuterError &&
    error.code === NO_LANE_LEFT_CLOSE_CODE &&
    error.closeReason === LINK_LANES_OFF_REASON
  )
}

/** The host refused the sign-in, or had no lane left: this share asks on a link of its own. */
export function isLaneRefusal(error: Error): boolean {
  return (
    error instanceof PairedE2EEAuthenticationError ||
    (error instanceof RelayOuterError &&
      (error.code === UNAUTHORIZED_CLOSE_CODE || error.code === NO_LANE_LEFT_CLOSE_CODE))
  )
}
