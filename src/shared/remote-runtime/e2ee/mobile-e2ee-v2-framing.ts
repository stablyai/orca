import nacl from 'tweetnacl'
import type { MobileE2EEPayloadKind, MobileE2EEV2Cipher } from './mobile-e2ee-v2-contract'
import { equalBytes } from './e2ee-byte-arrays'

export type MobileE2EEDirection = 'mobile-to-desktop' | 'desktop-to-mobile'

/** NaCl secretbox open: null for a box that fails authentication. */
export type SecretboxOpen = (
  box: Uint8Array,
  nonce: Uint8Array,
  key: Uint8Array
) => Uint8Array | null

/** NaCl secretbox seal: the MAC followed by the ciphertext, as tweetnacl returns it. */
export type SecretboxSeal = (message: Uint8Array, nonce: Uint8Array, key: Uint8Array) => Uint8Array

/** AES-256-GCM AEAD seal returning `[12-byte iv][16-byte tag][ciphertext]`. */
export type AeadSeal = (
  plaintext: Uint8Array,
  iv: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array
) => Uint8Array<ArrayBuffer>

/** AES-256-GCM AEAD open taking `[12-byte iv][16-byte tag][ciphertext]`; null on auth failure. */
export type AeadOpen = (
  frame: Uint8Array,
  iv: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array
) => Uint8Array | null

const NONCE_LENGTH = 24
const SECRETBOX_KEY_LENGTH = 32
const SECRETBOX_OVERHEAD_LENGTH = 16
const AES_GCM_IV_LENGTH = 12
const AES_GCM_TAG_LENGTH = 16
const SESSION_ID_LENGTH = 32
const HEADER_LENGTH = SESSION_ID_LENGTH + 1 + 1 + 8
const FRAME_VERSION = 2
const MAX_COUNTER = (1n << 64n) - 1n

export function sealMobileE2EEV2Frame(args: {
  payload: Uint8Array
  key: Uint8Array
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
  cipher?: MobileE2EEV2Cipher
  sealSecretbox?: SecretboxSeal
  sealAes256Gcm?: AeadSeal
}): Uint8Array<ArrayBuffer> {
  validateFrameInputs(args.key, args.sessionId, args.counter)
  const dirByte = directionByte(args.direction)
  const kindByte = payloadKindByte(args.payloadKind)
  if (args.cipher === 'aes-256-gcm') {
    if (!args.sealAes256Gcm) {
      throw new Error('AES-256-GCM seal primitive is unavailable')
    }
    // Pass the 42-byte header as AEAD AAD to avoid copying the payload into a combined plaintext buffer.
    const iv = encodeAesGcmIv(args.sessionId, dirByte, kindByte, args.counter)
    const aad = encodeHeader(args.sessionId, dirByte, kindByte, args.counter)
    return args.sealAes256Gcm(args.payload, iv, args.key, aad)
  }
  const nonce = encodeNonce(args.sessionId, dirByte, kindByte, args.counter)
  // Write header and payload directly into one plaintext buffer to avoid an extra allocation and copy.
  const plaintext = new Uint8Array(HEADER_LENGTH + args.payload.length)
  writeHeader(plaintext, args.sessionId, dirByte, kindByte, args.counter)
  plaintext.set(args.payload, HEADER_LENGTH)
  const ciphertext = (args.sealSecretbox ?? nacl.secretbox)(plaintext, nonce, args.key)
  const out = new Uint8Array(NONCE_LENGTH + ciphertext.length)
  out.set(nonce, 0)
  out.set(ciphertext, NONCE_LENGTH)
  return out
}

export function openMobileE2EEV2Frame(args: {
  frame: Uint8Array
  key: Uint8Array
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  expectedCounter: bigint
  cipher?: MobileE2EEV2Cipher
  openSecretbox?: SecretboxOpen
  openAes256Gcm?: AeadOpen
}): Uint8Array | null {
  validateFrameInputs(args.key, args.sessionId, args.expectedCounter)
  const dirByte = directionByte(args.direction)
  const kindByte = payloadKindByte(args.payloadKind)
  if (args.cipher === 'aes-256-gcm') {
    if (!args.openAes256Gcm || args.frame.length < AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH) {
      return null
    }
    const iv = encodeAesGcmIv(args.sessionId, dirByte, kindByte, args.expectedCounter)
    if (!equalBytes(args.frame.subarray(0, AES_GCM_IV_LENGTH), iv)) {
      return null
    }
    return args.openAes256Gcm(
      args.frame,
      iv,
      args.key,
      encodeHeader(args.sessionId, dirByte, kindByte, args.expectedCounter)
    )
  }
  if (args.frame.length < NONCE_LENGTH + SECRETBOX_OVERHEAD_LENGTH + HEADER_LENGTH) {
    return null
  }
  const nonce = encodeNonce(args.sessionId, dirByte, kindByte, args.expectedCounter)
  if (!equalBytes(args.frame.subarray(0, NONCE_LENGTH), nonce)) {
    return null
  }

  // The length check above must stay ahead of this: native libsodium crashes on a box shorter than its MAC.
  const openSecretbox = args.openSecretbox ?? nacl.secretbox.open
  const plaintext = openSecretbox(args.frame.subarray(NONCE_LENGTH), nonce, args.key)
  if (!plaintext) {
    return null
  }
  const header = encodeHeader(args.sessionId, dirByte, kindByte, args.expectedCounter)
  if (!equalBytes(plaintext.subarray(0, HEADER_LENGTH), header)) {
    return null
  }
  return plaintext.subarray(HEADER_LENGTH)
}

function writeHeader(
  target: Uint8Array,
  sessionId: Uint8Array,
  dirByte: number,
  kindByte: number,
  counter: bigint
): void {
  target.set(sessionId, 0)
  target[SESSION_ID_LENGTH] = dirByte
  target[SESSION_ID_LENGTH + 1] = kindByte
  writeUint64(target, SESSION_ID_LENGTH + 2, counter)
}

function encodeHeader(
  sessionId: Uint8Array,
  dirByte: number,
  kindByte: number,
  counter: bigint
): Uint8Array {
  const header = new Uint8Array(HEADER_LENGTH)
  writeHeader(header, sessionId, dirByte, kindByte, counter)
  return header
}

function encodeNonce(
  sessionId: Uint8Array,
  dirByte: number,
  kindByte: number,
  counter: bigint
): Uint8Array {
  const nonce = new Uint8Array(NONCE_LENGTH)
  // Fresh per-socket keys/sessionId make this direction/kind/counter nonce layout unique without another RNG draw.
  nonce.set(sessionId.subarray(0, 12), 0)
  nonce[12] = FRAME_VERSION
  nonce[13] = dirByte
  nonce[14] = kindByte
  nonce[15] = 0
  writeUint64(nonce, 16, counter)
  return nonce
}

function encodeAesGcmIv(
  sessionId: Uint8Array,
  dirByte: number,
  kindByte: number,
  counter: bigint
): Uint8Array {
  const iv = new Uint8Array(AES_GCM_IV_LENGTH)
  // Per-direction 256-bit key + monotonic 64-bit counter + payloadKind make every 96-bit IV strictly unique.
  iv[0] = sessionId[0]!
  iv[1] = sessionId[1]!
  iv[2] = FRAME_VERSION
  iv[3] = (dirByte << 1) | kindByte
  writeUint64(iv, 4, counter)
  return iv
}

function directionByte(direction: MobileE2EEDirection): number {
  return direction === 'mobile-to-desktop' ? 0 : 1
}

function payloadKindByte(kind: MobileE2EEPayloadKind): number {
  return kind === 'text' ? 0 : 1
}

function validateFrameInputs(key: Uint8Array, sessionId: Uint8Array, counter: bigint): void {
  if (key.length !== SECRETBOX_KEY_LENGTH) {
    throw new Error(`Invalid E2EE v2 key length: ${key.length}`)
  }
  if (sessionId.length !== SESSION_ID_LENGTH) {
    throw new Error(`Invalid E2EE v2 session ID length: ${sessionId.length}`)
  }
  if (counter < 0n || counter > MAX_COUNTER) {
    throw new Error(`Invalid E2EE v2 counter: ${counter}`)
  }
}

function writeUint64(target: Uint8Array, offset: number, value: bigint): void {
  if (value <= 0xffffffffn) {
    const lo = Number(value)
    target[offset] = 0
    target[offset + 1] = 0
    target[offset + 2] = 0
    target[offset + 3] = 0
    target[offset + 4] = (lo >>> 24) & 0xff
    target[offset + 5] = (lo >>> 16) & 0xff
    target[offset + 6] = (lo >>> 8) & 0xff
    target[offset + 7] = lo & 0xff
    return
  }
  const hi = Number(value >> 32n)
  const lo = Number(value & 0xffffffffn)
  target[offset] = (hi >>> 24) & 0xff
  target[offset + 1] = (hi >>> 16) & 0xff
  target[offset + 2] = (hi >>> 8) & 0xff
  target[offset + 3] = hi & 0xff
  target[offset + 4] = (lo >>> 24) & 0xff
  target[offset + 5] = (lo >>> 16) & 0xff
  target[offset + 6] = (lo >>> 8) & 0xff
  target[offset + 7] = lo & 0xff
}
