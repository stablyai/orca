// Share NaCl box format across desktop/CLI/mobile pairing with Node-compatible primitives, avoiding main imports from CLI.
import {
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomFillSync
} from 'node:crypto'
import nacl from 'tweetnacl'

const MAX_E2EE_TEXT_PLAINTEXT_BYTES = 4 * 1024 * 1024
const BOX_KEY_LENGTH = 32
const BOX_NONCE_LENGTH = 24
const BOX_OVERHEAD_LENGTH = 16
const LEGACY_E2EE_FRAME_OVERHEAD_BYTES = BOX_NONCE_LENGTH + BOX_OVERHEAD_LENGTH
export const MAX_E2EE_ENCRYPTED_BASE64_CHARACTERS =
  Math.ceil((MAX_E2EE_TEXT_PLAINTEXT_BYTES + LEGACY_E2EE_FRAME_OVERHEAD_BYTES) / 3) * 4

let textDecoder: TextDecoder | null = null
const USE_BUN_RANDOM_VALUES = typeof process !== 'undefined' && Boolean(process.versions?.bun)
const MAX_WEB_RANDOM_BYTES = 65_536

// RFC 8410 ASN.1 DER prefixes for raw 32-byte X25519 keys (16-byte PKCS#8 header, 12-byte SPKI header).
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20
])
const X25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00
])

function extractRawX25519Key(
  der: Uint8Array,
  prefix: Uint8Array,
  label: string
): Uint8Array<ArrayBuffer> {
  if (der.byteLength !== prefix.byteLength + BOX_KEY_LENGTH) {
    throw new Error(`Unexpected X25519 ${label} DER length: ${der.byteLength}`)
  }
  for (let i = 0; i < prefix.byteLength; i++) {
    if (der[i] !== prefix[i]) {
      throw new Error(`Unexpected X25519 ${label} DER prefix`)
    }
  }
  const out = new Uint8Array(BOX_KEY_LENGTH)
  out.set(der.subarray(prefix.byteLength, prefix.byteLength + BOX_KEY_LENGTH), 0)
  return out
}

/** HSalsa20(k, 0^16) matching NaCl `crypto_box_beforenm` (DJB sigma "expand 32-byte k"). */
function hsalsa20ZeroNonce(k: Uint8Array): Uint8Array<ArrayBuffer> {
  let x0 = 0x61707865
  let x5 = 0x3320646e
  let x10 = 0x79622d32
  let x15 = 0x6b206574
  let x1 = k[0]! | (k[1]! << 8) | (k[2]! << 16) | (k[3]! << 24)
  let x2 = k[4]! | (k[5]! << 8) | (k[6]! << 16) | (k[7]! << 24)
  let x3 = k[8]! | (k[9]! << 8) | (k[10]! << 16) | (k[11]! << 24)
  let x4 = k[12]! | (k[13]! << 8) | (k[14]! << 16) | (k[15]! << 24)
  let x11 = k[16]! | (k[17]! << 8) | (k[18]! << 16) | (k[19]! << 24)
  let x12 = k[20]! | (k[21]! << 8) | (k[22]! << 16) | (k[23]! << 24)
  let x13 = k[24]! | (k[25]! << 8) | (k[26]! << 16) | (k[27]! << 24)
  let x14 = k[28]! | (k[29]! << 8) | (k[30]! << 16) | (k[31]! << 24)
  let x6 = 0
  let x7 = 0
  let x8 = 0
  let x9 = 0

  for (let i = 0; i < 10; i++) {
    let t = (x0 + x12) | 0
    x4 ^= (t << 7) | (t >>> 25)
    t = (x4 + x0) | 0
    x8 ^= (t << 9) | (t >>> 23)
    t = (x8 + x4) | 0
    x12 ^= (t << 13) | (t >>> 19)
    t = (x12 + x8) | 0
    x0 ^= (t << 18) | (t >>> 14)

    t = (x5 + x1) | 0
    x9 ^= (t << 7) | (t >>> 25)
    t = (x9 + x5) | 0
    x13 ^= (t << 9) | (t >>> 23)
    t = (x13 + x9) | 0
    x1 ^= (t << 13) | (t >>> 19)
    t = (x1 + x13) | 0
    x5 ^= (t << 18) | (t >>> 14)

    t = (x10 + x6) | 0
    x14 ^= (t << 7) | (t >>> 25)
    t = (x14 + x10) | 0
    x2 ^= (t << 9) | (t >>> 23)
    t = (x2 + x14) | 0
    x6 ^= (t << 13) | (t >>> 19)
    t = (x6 + x2) | 0
    x10 ^= (t << 18) | (t >>> 14)

    t = (x15 + x11) | 0
    x3 ^= (t << 7) | (t >>> 25)
    t = (x3 + x15) | 0
    x7 ^= (t << 9) | (t >>> 23)
    t = (x7 + x3) | 0
    x11 ^= (t << 13) | (t >>> 19)
    t = (x11 + x7) | 0
    x15 ^= (t << 18) | (t >>> 14)

    t = (x0 + x3) | 0
    x1 ^= (t << 7) | (t >>> 25)
    t = (x1 + x0) | 0
    x2 ^= (t << 9) | (t >>> 23)
    t = (x2 + x1) | 0
    x3 ^= (t << 13) | (t >>> 19)
    t = (x3 + x2) | 0
    x0 ^= (t << 18) | (t >>> 14)

    t = (x5 + x4) | 0
    x6 ^= (t << 7) | (t >>> 25)
    t = (x6 + x5) | 0
    x7 ^= (t << 9) | (t >>> 23)
    t = (x7 + x6) | 0
    x4 ^= (t << 13) | (t >>> 19)
    t = (x4 + x7) | 0
    x5 ^= (t << 18) | (t >>> 14)

    t = (x10 + x9) | 0
    x11 ^= (t << 7) | (t >>> 25)
    t = (x11 + x10) | 0
    x8 ^= (t << 9) | (t >>> 23)
    t = (x8 + x11) | 0
    x9 ^= (t << 13) | (t >>> 19)
    t = (x9 + x8) | 0
    x10 ^= (t << 18) | (t >>> 14)

    t = (x15 + x14) | 0
    x12 ^= (t << 7) | (t >>> 25)
    t = (x12 + x15) | 0
    x13 ^= (t << 9) | (t >>> 23)
    t = (x13 + x12) | 0
    x14 ^= (t << 13) | (t >>> 19)
    t = (x14 + x13) | 0
    x15 ^= (t << 18) | (t >>> 14)
  }

  const out = new Uint8Array(BOX_KEY_LENGTH)
  out[0] = x0 & 0xff
  out[1] = (x0 >>> 8) & 0xff
  out[2] = (x0 >>> 16) & 0xff
  out[3] = (x0 >>> 24) & 0xff
  out[4] = x5 & 0xff
  out[5] = (x5 >>> 8) & 0xff
  out[6] = (x5 >>> 16) & 0xff
  out[7] = (x5 >>> 24) & 0xff
  out[8] = x10 & 0xff
  out[9] = (x10 >>> 8) & 0xff
  out[10] = (x10 >>> 16) & 0xff
  out[11] = (x10 >>> 24) & 0xff
  out[12] = x15 & 0xff
  out[13] = (x15 >>> 8) & 0xff
  out[14] = (x15 >>> 16) & 0xff
  out[15] = (x15 >>> 24) & 0xff
  out[16] = x6 & 0xff
  out[17] = (x6 >>> 8) & 0xff
  out[18] = (x6 >>> 16) & 0xff
  out[19] = (x6 >>> 24) & 0xff
  out[20] = x7 & 0xff
  out[21] = (x7 >>> 8) & 0xff
  out[22] = (x7 >>> 16) & 0xff
  out[23] = (x7 >>> 24) & 0xff
  out[24] = x8 & 0xff
  out[25] = (x8 >>> 8) & 0xff
  out[26] = (x8 >>> 16) & 0xff
  out[27] = (x8 >>> 24) & 0xff
  out[28] = x9 & 0xff
  out[29] = (x9 >>> 8) & 0xff
  out[30] = (x9 >>> 16) & 0xff
  out[31] = (x9 >>> 24) & 0xff
  return out
}

export function nodeRandomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  if (out.byteLength === 0) {
    return out
  }
  if (
    USE_BUN_RANDOM_VALUES &&
    out.byteLength <= MAX_WEB_RANDOM_BYTES &&
    typeof globalThis.crypto?.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(out)
  } else {
    randomFillSync(out)
  }
  return out
}

export function generateKeyPair(): nacl.BoxKeyPair {
  const { publicKey: pkDer, privateKey: skDer } = generateKeyPairSync('x25519', {
    publicKeyEncoding: { format: 'der', type: 'spki' },
    privateKeyEncoding: { format: 'der', type: 'pkcs8' }
  })
  try {
    return {
      publicKey: extractRawX25519Key(pkDer, X25519_SPKI_PREFIX, 'SPKI'),
      secretKey: extractRawX25519Key(skDer, X25519_PKCS8_PREFIX, 'PKCS#8')
    }
  } finally {
    skDer.fill(0)
  }
}

export function derivePublicKeyFromSecret(secretKey: Uint8Array): Uint8Array<ArrayBuffer> {
  if (secretKey.length !== BOX_KEY_LENGTH) {
    return Uint8Array.from(nacl.box.keyPair.fromSecretKey(secretKey).publicKey)
  }
  const skDer = new Uint8Array(X25519_PKCS8_PREFIX.byteLength + BOX_KEY_LENGTH)
  skDer.set(X25519_PKCS8_PREFIX, 0)
  skDer.set(secretKey, X25519_PKCS8_PREFIX.byteLength)
  try {
    const priv = createPrivateKey({
      key: Buffer.from(skDer.buffer),
      format: 'der',
      type: 'pkcs8'
    })
    const pkDer = createPublicKey(priv).export({ format: 'der', type: 'spki' })
    return extractRawX25519Key(pkDer, X25519_SPKI_PREFIX, 'SPKI')
  } finally {
    skDer.fill(0)
  }
}

export function deriveSharedKey(ourSecretKey: Uint8Array, peerPublicKey: Uint8Array): Uint8Array {
  if (ourSecretKey.length !== BOX_KEY_LENGTH || peerPublicKey.length !== BOX_KEY_LENGTH) {
    return nacl.box.before(peerPublicKey, ourSecretKey)
  }
  const skDer = new Uint8Array(X25519_PKCS8_PREFIX.byteLength + BOX_KEY_LENGTH)
  const pkDer = new Uint8Array(X25519_SPKI_PREFIX.byteLength + BOX_KEY_LENGTH)
  skDer.set(X25519_PKCS8_PREFIX, 0)
  skDer.set(ourSecretKey, X25519_PKCS8_PREFIX.byteLength)
  pkDer.set(X25519_SPKI_PREFIX, 0)
  pkDer.set(peerPublicKey, X25519_SPKI_PREFIX.byteLength)
  let rawShared: Buffer | null = null
  try {
    const privateKey = createPrivateKey({
      key: Buffer.from(skDer.buffer),
      format: 'der',
      type: 'pkcs8'
    })
    const publicKey = createPublicKey({
      key: Buffer.from(pkDer.buffer),
      format: 'der',
      type: 'spki'
    })
    rawShared = diffieHellman({ privateKey, publicKey })
    if (rawShared.byteLength !== BOX_KEY_LENGTH) {
      throw new Error(`Unexpected X25519 shared secret length: ${rawShared.byteLength}`)
    }
    return hsalsa20ZeroNonce(rawShared)
  } catch {
    // OpenSSL/BoringSSL rejects low-order X25519 points; fall back to NaCl for exact compatibility.
    return nacl.box.before(peerPublicKey, ourSecretKey)
  } finally {
    skDer.fill(0)
    rawShared?.fill(0)
  }
}

export function publicKeyFromBase64(b64: string): Uint8Array {
  if (b64.length > 44) {
    throw new Error('Invalid public key: encoded value is too large')
  }
  const key = Uint8Array.from(Buffer.from(b64, 'base64'))
  if (key.length !== BOX_KEY_LENGTH) {
    throw new Error(`Invalid public key: expected 32 bytes, got ${key.length}`)
  }
  return key
}

export function publicKeyToBase64(key: Uint8Array): string {
  return Buffer.from(key.buffer, key.byteOffset, key.byteLength).toString('base64')
}

export function encrypt(plaintext: string, sharedKey: Uint8Array): string {
  const messageBytes = Buffer.from(plaintext, 'utf8')
  const encrypted = encryptBytes(messageBytes, sharedKey)
  return Buffer.from(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength).toString(
    'base64'
  )
}

export function decrypt(encrypted: string, sharedKey: Uint8Array): string | null {
  if (encrypted.length > MAX_E2EE_ENCRYPTED_BASE64_CHARACTERS) {
    return null
  }
  const raw = Buffer.from(encrypted, 'base64')
  const bundle = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  const plaintext = decryptBytes(bundle, sharedKey)
  return plaintext ? (textDecoder ??= new TextDecoder()).decode(plaintext) : null
}

export function encryptBytes(
  plaintext: Uint8Array<ArrayBufferLike>,
  sharedKey: Uint8Array
): Uint8Array<ArrayBuffer> {
  const nonce = nodeRandomBytes(BOX_NONCE_LENGTH)
  const ciphertext = nacl.box.after(plaintext, nonce, sharedKey)

  const bundle = new Uint8Array(nonce.length + ciphertext.length)
  bundle.set(nonce)
  bundle.set(ciphertext, nonce.length)

  return bundle
}

export function decryptBytes(bundle: Uint8Array, sharedKey: Uint8Array): Uint8Array | null {
  if (bundle.length < BOX_NONCE_LENGTH + BOX_OVERHEAD_LENGTH) {
    return null
  }

  const nonce = bundle.subarray(0, BOX_NONCE_LENGTH)
  const ciphertext = bundle.subarray(BOX_NONCE_LENGTH)
  const plaintext = nacl.box.open.after(ciphertext, nonce, sharedKey)

  if (!plaintext) {
    return null
  }

  return plaintext
}
