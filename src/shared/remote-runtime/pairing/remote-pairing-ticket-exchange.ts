import type { PairingOffer } from './mobile-relay-pairing-offer'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from './paired-runtime-connection'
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
 * Swap an already saved access link's pairing token for one generated here, returning what
 * `saveExchanged` returns, or null when the link stays as saved. The host keeps accepting the link
 * until this client first signs in with the new token, so any failure (older host, refusal,
 * timeout, failed save) leaves the saved link working. Call it only after the link is saved: a save
 * the store refuses must never reach the host, or the retry finds the link already claimed.
 */
export async function exchangeRemotePairingTicket<TSaved>(args: {
  offer: PairingOffer
  hostCapabilities: readonly string[] | undefined
  saveExchanged: (deviceToken: string) => Promise<TSaved>
  send?: typeof sendRemoteRuntimeRequestOnSocket
  timeoutMs?: number
}): Promise<TSaved | null> {
  if (!args.hostCapabilities?.includes(PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY)) {
    return null
  }
  const deviceToken = randomHexToken()
  // The link's own address has just answered; the server's preferred one may be out of reach.
  const dial = (offer: PairingOffer): PairedRuntimeConnection => ({
    ...pairedRuntimeConnectionFromOffer(offer),
    dialsOwnEndpoint: true
  })
  const send = args.send ?? sendRemoteRuntimeRequestOnSocket
  let saved: TSaved
  try {
    const response = await send(
      dial(args.offer),
      EXCHANGE_PAIRING_TICKET_METHOD,
      { deviceToken },
      args.timeoutMs ?? EXCHANGE_TIMEOUT_MS,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
    if (!response.ok) {
      return null
    }
    saved = await args.saveExchanged(deviceToken)
  } catch {
    return null
  }
  // Sign in once now so the host retires the link immediately; a host downgraded before this
  // client's first later use would not know the new token. The host already stored it, so a
  // failure here still leaves the new token working.
  await send(
    dial({ ...args.offer, deviceToken }),
    'status.get',
    undefined,
    args.timeoutMs ?? EXCHANGE_TIMEOUT_MS,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  ).catch(() => undefined)
  return saved
}
