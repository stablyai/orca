import nacl from 'tweetnacl'
import type { MobileE2EEPayloadKind } from './mobile-e2ee-v2-contract'

export type MobileE2EEDirection = 'mobile-to-desktop' | 'desktop-to-mobile'

/** NaCl secretbox open: null for a box that fails authentication. */
export type SecretboxOpen = (
  box: Uint8Array,
  nonce: Uint8Array,
  key: Uint8Array
) => Uint8Array | null

/** NaCl secretbox seal: the MAC followed by the ciphertext, as tweetnacl returns it. */
export type SecretboxSeal = (message: Uint8Array, nonce: Uint8Array, key: Uint8Array) => Uint8Array

const NONCE_LENGTH = 24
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
  sealSecretbox?: SecretboxSeal
}): Uint8Array<ArrayBuffer> {
  validateFrameInputs(args.key, args.sessionId, args.counter)
  const nonce = encodeNonce(args)
  // Write header and payload directly into one plaintext buffer to avoid an extra allocation and copy.
  const plaintext = new Uint8Array(HEADER_LENGTH + args.payload.length)
  writeHeader(plaintext, args)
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
  openSecretbox?: SecretboxOpen
}): Uint8Array | null {
  validateFrameInputs(args.key, args.sessionId, args.expectedCounter)
  if (args.frame.length < NONCE_LENGTH + nacl.secretbox.overheadLength + HEADER_LENGTH) {
    return null
  }
  const expected = {
    sessionId: args.sessionId,
    direction: args.direction,
    payloadKind: args.payloadKind,
    counter: args.expectedCounter
  }
  const nonce = encodeNonce(expected)
  if (!equalBytes(args.frame.subarray(0, NONCE_LENGTH), nonce)) {
    return null
  }

  // The length check above must stay ahead of this: native libsodium crashes on a box shorter than its MAC.
  const openSecretbox = args.openSecretbox ?? nacl.secretbox.open
  const plaintext = openSecretbox(args.frame.subarray(NONCE_LENGTH), nonce, args.key)
  if (!plaintext) {
    return null
  }
  const header = encodeHeader(expected)
  if (!equalBytes(plaintext.subarray(0, HEADER_LENGTH), header)) {
    return null
  }
  return plaintext.subarray(HEADER_LENGTH)
}

function writeHeader(
  target: Uint8Array,
  args: {
    sessionId: Uint8Array
    direction: MobileE2EEDirection
    payloadKind: MobileE2EEPayloadKind
    counter: bigint
  }
): void {
  target.set(args.sessionId, 0)
  target[SESSION_ID_LENGTH] = directionByte(args.direction)
  target[SESSION_ID_LENGTH + 1] = payloadKindByte(args.payloadKind)
  writeUint64(target, SESSION_ID_LENGTH + 2, args.counter)
}

function encodeHeader(args: {
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
}): Uint8Array {
  const header = new Uint8Array(HEADER_LENGTH)
  writeHeader(header, args)
  return header
}

function encodeNonce(args: {
  sessionId: Uint8Array
  direction: MobileE2EEDirection
  payloadKind: MobileE2EEPayloadKind
  counter: bigint
}): Uint8Array {
  const nonce = new Uint8Array(NONCE_LENGTH)
  // Fresh per-socket keys/sessionId make this direction/kind/counter nonce layout unique without another RNG draw.
  nonce.set(args.sessionId.subarray(0, 12), 0)
  nonce[12] = FRAME_VERSION
  nonce[13] = directionByte(args.direction)
  nonce[14] = payloadKindByte(args.payloadKind)
  nonce[15] = 0
  writeUint64(nonce, 16, args.counter)
  return nonce
}

function directionByte(direction: MobileE2EEDirection): number {
  return direction === 'mobile-to-desktop' ? 0 : 1
}

function payloadKindByte(kind: MobileE2EEPayloadKind): number {
  return kind === 'text' ? 0 : 1
}

function validateFrameInputs(key: Uint8Array, sessionId: Uint8Array, counter: bigint): void {
  if (key.length !== nacl.secretbox.keyLength) {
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
  let remaining = value
  for (let index = 7; index >= 0; index--) {
    target[offset + index] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false
  }
  let difference = 0
  for (let index = 0; index < left.length; index++) {
    difference |= left[index]! ^ right[index]!
  }
  return difference === 0
}
