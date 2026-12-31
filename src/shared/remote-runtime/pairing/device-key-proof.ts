import nacl from 'tweetnacl'
import { decodeCanonicalBase64Fixed } from '../e2ee/canonical-base64'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

// share-send: a teammate's held message (bot-team-share-seal.ts), never a connection's proof.
export type DeviceProofPurpose = 'auth' | 'redeem' | 'register' | 'share-send'

const DOMAIN = 'orca-device-proof/v1'
const TRANSCRIPT_HASH_BYTES = 32
const PUBLIC_KEY_BYTES = 32
const SIGNATURE_BYTES = 64
let textEncoder: TextEncoder | null = null
let authPrefix: Uint8Array | null = null
let redeemPrefix: Uint8Array | null = null
let registerPrefix: Uint8Array | null = null
let shareSendPrefix: Uint8Array | null = null

function encodeUtf8(value: string): Uint8Array {
  return (textEncoder ??= new TextEncoder()).encode(value)
}

function getPurposePrefix(purpose: string): Uint8Array {
  switch (purpose) {
    case 'auth':
      return (authPrefix ??= encodeUtf8(`${DOMAIN}\0auth\0`))
    case 'redeem':
      return (redeemPrefix ??= encodeUtf8(`${DOMAIN}\0redeem\0`))
    case 'register':
      return (registerPrefix ??= encodeUtf8(`${DOMAIN}\0register\0`))
    case 'share-send':
      return (shareSendPrefix ??= encodeUtf8(`${DOMAIN}\0share-send\0`))
    default:
      return encodeUtf8(`${DOMAIN}\0${purpose}\0`)
  }
}

/** `orca-device-proof/v1 \0 purpose \0 transcriptHash`: one connection, one purpose. */
export function encodeDeviceProofMessage(
  purpose: DeviceProofPurpose,
  transcriptHash: Uint8Array
): Uint8Array {
  if (transcriptHash.length !== TRANSCRIPT_HASH_BYTES) {
    throw new Error('device proof needs a 32-byte transcript hash')
  }
  const prefix = getPurposePrefix(purpose)
  const message = new Uint8Array(prefix.length + transcriptHash.length)
  message.set(prefix)
  message.set(transcriptHash, prefix.length)
  return message
}

export function decodeCanonicalBase64(value: unknown, byteLength: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    return null
  }
  return decodeCanonicalBase64Fixed(value, byteLength, 256)
}

export function isDevicePublicKeyB64(value: unknown): value is string {
  return decodeCanonicalBase64(value, PUBLIC_KEY_BYTES) !== null
}

export function isDeviceProofB64(value: unknown): value is string {
  return decodeCanonicalBase64(value, SIGNATURE_BYTES) !== null
}

export function verifyDeviceProof(args: {
  devicePublicKeyB64: unknown
  deviceProofB64: unknown
  purpose: DeviceProofPurpose
  transcriptHashB64: string
  verifySignature?: (message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array) => boolean
}): boolean {
  const publicKey = decodeCanonicalBase64(args.devicePublicKeyB64, PUBLIC_KEY_BYTES)
  const signature = decodeCanonicalBase64(args.deviceProofB64, SIGNATURE_BYTES)
  const transcriptHash = decodeCanonicalBase64(args.transcriptHashB64, TRANSCRIPT_HASH_BYTES)
  if (!publicKey || !signature || !transcriptHash) {
    return false
  }
  const verifySignature = args.verifySignature ?? nacl.sign.detached.verify
  return verifySignature(
    encodeDeviceProofMessage(args.purpose, transcriptHash),
    signature,
    publicKey
  )
}

// Remove controls/bidi from approval/device-list labels so one device cannot disguise itself as another.
export function sanitizeDeviceLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback
  }
  const cleaned = sliceAtCodeUnitLimit(
    value
      .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '')
      .replace(/\s+/g, ' ')
      .trim(),
    64
  )
  return cleaned.length > 0 ? cleaned : fallback
}
