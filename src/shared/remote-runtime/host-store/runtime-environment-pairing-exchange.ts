import {
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../host-catalog/runtime-environments'
import type { PairingOffer } from '../pairing/mobile-relay-pairing-offer'
import { encodePairingOffer } from '../pairing/pairing'
import { exchangeRemotePairingTicket } from '../pairing/remote-pairing-ticket-exchange'
import type { sendRemoteRuntimeRequestOnSocket } from '../requests/remote-runtime-request-socket'
import { updateEnvironmentFromPairingCode } from './runtime-environment-store'

/** Moves a just-saved server onto a token only this machine holds; on any failure it keeps the saved link. */
export async function exchangeSavedEnvironmentPairing(args: {
  userDataPath: string
  saved: KnownRuntimeEnvironment
  offer: PairingOffer
  hostCapabilities: readonly string[] | undefined
  send?: typeof sendRemoteRuntimeRequestOnSocket
}): Promise<KnownRuntimeEnvironment> {
  const exchanged = await exchangeRemotePairingTicket({
    offer: args.offer,
    hostCapabilities: args.hostCapabilities,
    send: args.send,
    saveExchanged: (deviceToken) =>
      updateEnvironmentFromPairingCode(args.userDataPath, args.saved.id, {
        pairingCode: encodePairingOffer({ ...getPreferredPairingOffer(args.saved), deviceToken }),
        expectedPairingRevision: args.saved.pairingRevision ?? args.saved.createdAt
      })
  })
  return exchanged ?? args.saved
}
