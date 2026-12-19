import { createNonSecureContextUuid } from '../../identifiers/non-secure-context-uuid'
import {
  BOOTSTRAP_PAIRING_DEFAULT_TTL_MS,
  BOOTSTRAP_PAIRING_VERSION,
  encodeBootstrapPairingLink
} from '../../remote-runtime/pairing/bootstrap-pairing-link'

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A fresh one-time pairing link for a coordinator that does not exist yet (Web Crypto randomness). */
export function mintCoordinatorBootstrapLink(input: {
  endpoint: string
  name: string
  now?: number
  ttlMs?: number
}): string {
  const token = new Uint8Array(32)
  crypto.getRandomValues(token)
  return encodeBootstrapPairingLink({
    v: BOOTSTRAP_PAIRING_VERSION,
    endpoint: input.endpoint,
    deviceId: createNonSecureContextUuid(),
    token: base64Url(token),
    expiresAt: (input.now ?? Date.now()) + (input.ttlMs ?? BOOTSTRAP_PAIRING_DEFAULT_TTL_MS),
    name: input.name
  })
}
