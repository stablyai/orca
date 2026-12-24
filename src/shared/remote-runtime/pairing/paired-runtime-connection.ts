import type {
  PairedE2EEAuthCredential,
  PairedE2EEDeviceKeyCredential,
  PairedE2EETokenCredential
} from '../e2ee/paired-e2ee-client-handshake'
import type { PairingOffer } from './mobile-relay-pairing-offer'

// Connections carry credentials that may evolve beyond tokens; PairingOffer describes pairing input instead.
export type PairedRuntimeConnection = {
  endpoint: string
  hostPublicKeyB64: string
  /** A pairing's device token, or a device key (a shared agent's host, signed in by key alone). */
  credential: PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential
  pairedDeviceId?: string
  /** A server Orca itself runs in WSL or over SSH, still reachable when policy disables remote access. */
  orcaDeployed?: true
}

type OfferConnectionFields = Pick<
  PairingOffer,
  'endpoint' | 'deviceToken' | 'publicKeyB64' | 'pairedDeviceId'
> &
  Partial<Pick<PairingOffer, 'v' | 'scope'>>

export function pairedRuntimeConnectionFromOffer(
  offer: OfferConnectionFields
): PairedRuntimeConnection {
  return {
    endpoint: offer.endpoint,
    hostPublicKeyB64: offer.publicKeyB64,
    credential: { kind: 'token', deviceToken: offer.deviceToken },
    ...(offer.pairedDeviceId ? { pairedDeviceId: offer.pairedDeviceId } : {})
  }
}

/** For servers Orca deployed itself; a link someone pasted never goes through here. */
export function orcaDeployedConnectionFromOffer(
  offer: OfferConnectionFields
): PairedRuntimeConnection {
  return { ...pairedRuntimeConnectionFromOffer(offer), orcaDeployed: true }
}

// The token request envelopes still carry on the wire; a keyed socket carries none.
export function pairedRuntimeConnectionToken(connection: PairedRuntimeConnection): string {
  return connection.credential.kind === 'token' ? connection.credential.deviceToken : ''
}

/** The token auth a pairing signs in with, with the teammate view its connection names. */
export function pairedRuntimeTokenCredential(
  connection: PairedRuntimeConnection
): PairedE2EETokenCredential {
  return connection.credential.kind === 'token'
    ? connection.credential
    : { kind: 'token', deviceToken: '' }
}

/** What names this pairing among the host's: its token, or its device key's id. */
export function pairedRuntimeConnectionIdentity(connection: PairedRuntimeConnection): string {
  return connection.credential.kind === 'token'
    ? connection.credential.deviceToken
    : `device-key:${connection.credential.deviceId}`
}

/** What names this connection among the pairing's: a teammate view's connection is its own, beside
 *  the pairing's plain one and any other view's (teammate-view-auth.ts). */
export function pairedRuntimeConnectionViewIdentity(connection: PairedRuntimeConnection): string {
  const view = connection.credential.teammateView
  const identity = pairedRuntimeConnectionIdentity(connection)
  return view ? `${identity}\nview:${view.botId ?? ''}:${view.accountId}` : identity
}
