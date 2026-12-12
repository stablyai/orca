import type { PairingOffer } from './mobile-relay-pairing-offer'
import { encodePairingOffer } from './pairing'
import { pairedRuntimeConnectionFromOffer } from './paired-runtime-connection'
import {
  EXCHANGE_PAIRING_TICKET_METHOD,
  PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY
} from './ticket-exchange-capability'
import { sendRemoteRuntimeRequestOnSocket } from '../requests/remote-runtime-request-socket'

const EXCHANGE_TIMEOUT_MS = 10_000
const MAX_PENDING_PROPOSALS = 32
const pendingProposals = new Map<string, string>()

function randomHexToken(): string {
  const bytes = new Uint8Array(24)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function pendingProposalKey(offer: PairingOffer): string {
  return `${offer.publicKeyB64}\0${offer.deviceToken}`
}

function rememberPendingProposal(key: string, deviceToken: string): void {
  pendingProposals.delete(key)
  pendingProposals.set(key, deviceToken)
  if (pendingProposals.size > MAX_PENDING_PROPOSALS) {
    const oldest = pendingProposals.keys().next().value
    if (oldest !== undefined) {
      pendingProposals.delete(oldest)
    }
  }
}

export type RemotePairingTicketExchange = {
  pairingCode: string
  /** Signs in with the new token, retiring the link; call only after pairingCode is saved. */
  confirm: () => Promise<void>
}

const unchanged = (pairingCode: string): RemotePairingTicketExchange => ({
  pairingCode,
  confirm: async () => {}
})

/**
 * Swap an access link's pairing token for one generated here, returning the pairing code to save.
 * The host keeps accepting the link until this client first signs in with the new token, so any
 * failure (older host, refusal, timeout) returns the original code unchanged.
 */
export async function exchangeRemotePairingTicket(args: {
  pairingCode: string
  offer: PairingOffer
  hostCapabilities: readonly string[] | undefined
  send?: typeof sendRemoteRuntimeRequestOnSocket
  timeoutMs?: number
}): Promise<RemotePairingTicketExchange> {
  if (!args.hostCapabilities?.includes(PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY)) {
    return unchanged(args.pairingCode)
  }
  const proposalKey = pendingProposalKey(args.offer)
  // Reuse an unconfirmed proposal so a retry after a lost reply or failed local save hits the
  // host's idempotent path instead of falling back on ticket_exchange_pending.
  const deviceToken = pendingProposals.get(proposalKey) ?? randomHexToken()
  rememberPendingProposal(proposalKey, deviceToken)
  const send = args.send ?? sendRemoteRuntimeRequestOnSocket
  try {
    const response = await send(
      pairedRuntimeConnectionFromOffer(args.offer),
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
      return unchanged(args.pairingCode)
    }
    const exchanged = { ...args.offer, deviceToken }
    return {
      pairingCode: encodePairingOffer(exchanged),
      // Sign in once right after saving so the host retires the link immediately; a host downgraded
      // before this client's first later use would not know the new token. The host already stored
      // it, so a failure here still leaves the new token working.
      confirm: async () => {
        pendingProposals.delete(proposalKey)
        await send(
          pairedRuntimeConnectionFromOffer(exchanged),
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
      }
    }
  } catch {
    return unchanged(args.pairingCode)
  }
}
