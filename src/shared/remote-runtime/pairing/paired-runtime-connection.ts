import type {
  PairedE2EEAuthCredential,
  PairedE2EEDeviceKeyCredential,
  PairedE2EETokenCredential
} from '../e2ee/paired-e2ee-client-handshake'
import type { PairingOffer } from './mobile-relay-pairing-offer'

/** Only for read-only requests and opening a tunnel before its first stream. */
export type IndependentRouteDial<T> = {
  signal: AbortSignal
  deadline: number
  failed?: Set<string>
  open: (endpoint: string, signal: AbortSignal) => Promise<T>
}

// Connections carry credentials that may evolve beyond tokens; PairingOffer describes pairing input instead.
export type PairedRuntimeConnection = {
  endpoint: string
  /** Desktop-only dial policy. The saved endpoint still identifies the pairing in connection caches. */
  directRoute?: {
    endpoint(): string
    independent?<T>(dial: IndependentRouteDial<T>): Promise<T>
    prepare(signal?: AbortSignal): Promise<void>
    disconnected(): void
    connected(): void
  }
  hostPublicKeyB64: string
  /** A pairing's device token, or a device key (a shared agent's host, signed in by key alone). */
  credential: PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential
  pairedDeviceId?: string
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
