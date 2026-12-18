import { abortSignalReason, throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import type { PairingOffer } from './mobile-relay-pairing-offer'
import { encodePairingOffer } from './pairing'
import { pairedRuntimeConnectionFromOffer } from './paired-runtime-connection'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from './ticket-exchange-capability'
import { sendRemoteRuntimeRequestOnSocket } from '../requests/remote-runtime-request-socket'

const EXCHANGE_TIMEOUT_MS = 10_000

function randomHexToken(): string {
  const bytes = new Uint8Array(24)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Swap an access link's pairing token for one generated here, returning the pairing code to save.
 * The host keeps accepting the link until this client first signs in with the new token, so any
 * failure (older host, refusal, timeout) returns the original code unchanged. Once the host
 * accepts the replacement it must be saved even if cancellation arrives, so callers pass
 * `onReplacementAccepted` and treat that as their commit point.
 */
export async function exchangeRemotePairingTicket(args: {
  pairingCode: string
  offer: PairingOffer
  hostCapabilities: readonly string[] | undefined
  send?: typeof sendRemoteRuntimeRequestOnSocket
  timeoutMs?: number
  signal?: AbortSignal
  onReplacementAccepted?: () => void
}): Promise<string> {
  throwIfSignalAborted(args.signal)
  if (!args.hostCapabilities?.includes(PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY)) {
    return args.pairingCode
  }
  const deviceToken = randomHexToken()
  const send = args.send ?? sendRemoteRuntimeRequestOnSocket
  const response = await send(
    pairedRuntimeConnectionFromOffer(args.offer),
    EXCHANGE_PAIRING_TICKET_METHOD,
    { deviceToken },
    args.timeoutMs ?? EXCHANGE_TIMEOUT_MS,
    undefined,
    undefined,
    args.signal,
    undefined,
    undefined,
    undefined
  ).catch(() => null)
  if (!response?.ok) {
    if (args.signal?.aborted) {
      throw abortSignalReason(args.signal)
    }
    return args.pairingCode
  }
  // Why: the host durably accepted the replacement; it must reach the store even if cancel arrives.
  args.onReplacementAccepted?.()
  const exchanged = { ...args.offer, deviceToken }
  // Sign in once now so the host retires the link immediately; a host downgraded before this
  // client's first later use would not know the new token. The host already stored it, so a
  // failure here still leaves the new token working.
  await send(
    pairedRuntimeConnectionFromOffer(exchanged),
    'status.get',
    undefined,
    args.timeoutMs ?? EXCHANGE_TIMEOUT_MS,
    undefined,
    undefined,
    args.signal,
    undefined,
    undefined,
    undefined
  ).catch(() => undefined)
  return encodePairingOffer(exchanged)
}
