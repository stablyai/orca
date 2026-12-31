// Native Node/Bun Ed25519 signing and verification using NaCl's 32-byte public / 64-byte (seed || pub) key layout.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'

const ED25519_SEED_LENGTH = 32
const ED25519_PUBLIC_KEY_LENGTH = 32
const ED25519_SECRET_KEY_LENGTH = 64
const ED25519_SIGNATURE_LENGTH = 64

// RFC 8410 ASN.1 DER prefixes for raw 32-byte Ed25519 keys (OID 1.3.101.112).
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
])
const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
])

export type Ed25519KeyPair = {
  publicKey: Uint8Array<ArrayBuffer>
  secretKey: Uint8Array<ArrayBuffer>
}

function assertEd25519Der(
  der: Uint8Array,
  prefix: Uint8Array,
  rawLength: number,
  label: string
): void {
  if (der.byteLength !== prefix.byteLength + rawLength) {
    throw new Error(`Unexpected Ed25519 ${label} DER length: ${der.byteLength}`)
  }
  for (let i = 0; i < prefix.byteLength; i++) {
    if (der[i] !== prefix[i]) {
      throw new Error(`Unexpected Ed25519 ${label} DER prefix`)
    }
  }
}

export function generateEd25519KeyPair(): Ed25519KeyPair {
  const { publicKey: pkDer, privateKey: skDer } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'der', type: 'spki' },
    privateKeyEncoding: { format: 'der', type: 'pkcs8' }
  })
  try {
    assertEd25519Der(pkDer, ED25519_SPKI_PREFIX, ED25519_PUBLIC_KEY_LENGTH, 'SPKI')
    assertEd25519Der(skDer, ED25519_PKCS8_PREFIX, ED25519_SEED_LENGTH, 'PKCS#8')
    const publicKey = new Uint8Array(ED25519_PUBLIC_KEY_LENGTH)
    publicKey.set(
      pkDer.subarray(
        ED25519_SPKI_PREFIX.byteLength,
        ED25519_SPKI_PREFIX.byteLength + ED25519_PUBLIC_KEY_LENGTH
      ),
      0
    )
    const secretKey = new Uint8Array(ED25519_SECRET_KEY_LENGTH)
    secretKey.set(
      skDer.subarray(
        ED25519_PKCS8_PREFIX.byteLength,
        ED25519_PKCS8_PREFIX.byteLength + ED25519_SEED_LENGTH
      ),
      0
    )
    secretKey.set(publicKey, ED25519_SEED_LENGTH)
    return { publicKey, secretKey }
  } finally {
    skDer.fill(0)
  }
}

export function signEd25519Detached(
  message: Uint8Array,
  secretKey: Uint8Array
): Uint8Array<ArrayBuffer> {
  if (secretKey.byteLength !== ED25519_SECRET_KEY_LENGTH) {
    throw new Error('bad secret key size')
  }
  const skDer = new Uint8Array(ED25519_PKCS8_PREFIX.byteLength + ED25519_SEED_LENGTH)
  skDer.set(ED25519_PKCS8_PREFIX, 0)
  skDer.set(secretKey.subarray(0, ED25519_SEED_LENGTH), ED25519_PKCS8_PREFIX.byteLength)
  try {
    const privateKey = createPrivateKey({
      key: Buffer.from(skDer.buffer, skDer.byteOffset, skDer.byteLength),
      format: 'der',
      type: 'pkcs8'
    })
    const sig = sign(null, message, privateKey)
    if (sig.byteLength !== ED25519_SIGNATURE_LENGTH) {
      throw new Error(`Unexpected Ed25519 signature length: ${sig.byteLength}`)
    }
    const out = new Uint8Array(ED25519_SIGNATURE_LENGTH)
    out.set(sig, 0)
    return out
  } finally {
    skDer.fill(0)
  }
}

export function verifyEd25519Detached(
  message: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array
): boolean {
  if (
    publicKey.byteLength !== ED25519_PUBLIC_KEY_LENGTH ||
    signature.byteLength !== ED25519_SIGNATURE_LENGTH
  ) {
    return false
  }
  const pkDer = new Uint8Array(ED25519_SPKI_PREFIX.byteLength + ED25519_PUBLIC_KEY_LENGTH)
  pkDer.set(ED25519_SPKI_PREFIX, 0)
  pkDer.set(publicKey, ED25519_SPKI_PREFIX.byteLength)
  try {
    const keyObject = createPublicKey({
      key: Buffer.from(pkDer.buffer, pkDer.byteOffset, pkDer.byteLength),
      format: 'der',
      type: 'spki'
    })
    return verify(null, message, keyObject, signature)
  } catch {
    return false
  }
}
