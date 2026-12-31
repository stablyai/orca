import { createCipheriv, createDecipheriv, createHash } from 'node:crypto'
import {
  decrypt,
  decryptBytes,
  deriveSharedKey,
  encrypt,
  encryptBytes,
  generateKeyPair,
  nodeRandomBytes,
  publicKeyFromBase64,
  publicKeyToBase64
} from './e2ee-crypto'
import { verifyEd25519Detached } from './ed25519-crypto'
import { deriveMobileE2EEV2KeySchedule } from './mobile-e2ee-v2-node-key-schedule'
import type { PairedE2EEPrimitives } from '../paired-e2ee-primitives'

const TEXT_DECODER = new TextDecoder()
const BASE64_DECODE_TABLE = new Int8Array(128)
for (let index = 0; index < 128; index++) {
  BASE64_DECODE_TABLE[index] = -1
}
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let index = 0; index < alphabet.length; index++) {
    BASE64_DECODE_TABLE[alphabet.charCodeAt(index)] = index
  }
}

export function decodeNodeCanonicalBase64(
  value: string,
  maxEncodedCharacters?: number
): Uint8Array | null {
  const len = value.length
  if ((maxEncodedCharacters !== undefined && len > maxEncodedCharacters) || (len & 3) !== 0) {
    return null
  }
  if (len === 0) {
    return new Uint8Array(0)
  }
  const padding = value.charCodeAt(len - 1) === 61 ? (value.charCodeAt(len - 2) === 61 ? 2 : 1) : 0
  const dataLen = len - padding
  for (let index = 0; index < dataLen; index++) {
    const code = value.charCodeAt(index)
    if (code >= 128 || BASE64_DECODE_TABLE[code]! < 0) {
      return null
    }
  }
  if (padding > 0) {
    const lastSextet = BASE64_DECODE_TABLE[value.charCodeAt(dataLen - 1)]!
    if ((lastSextet & (padding === 2 ? 0x0f : 0x03)) !== 0) {
      return null
    }
  }
  const bytes = Buffer.from(value, 'base64')
  return bytes.byteLength === (len >> 2) * 3 - padding ? bytes : null
}

const AES_GCM_IV_LENGTH = 12
const AES_GCM_TAG_LENGTH = 16

export function sealNodeAes256Gcm(
  plaintext: Uint8Array,
  iv: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array
): Uint8Array<ArrayBuffer> {
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const ciphertext = cipher.update(plaintext)
  cipher.final()
  const tag = cipher.getAuthTag()
  const out = new Uint8Array(AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH + ciphertext.byteLength)
  out.set(iv, 0)
  out.set(tag, AES_GCM_IV_LENGTH)
  out.set(ciphertext, AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH)
  return out
}

export function openNodeAes256Gcm(
  frame: Uint8Array,
  iv: Uint8Array,
  key: Uint8Array,
  aad: Uint8Array
): Uint8Array | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(frame.subarray(AES_GCM_IV_LENGTH, AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH))
    const plaintext = decipher.update(frame.subarray(AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH))
    decipher.final()
    return new Uint8Array(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength)
  } catch {
    return null
  }
}

const SHA256_DIGEST_LENGTH = 32

function nodeSha256(data: Uint8Array): Uint8Array<ArrayBuffer> {
  const digest = createHash('sha256').update(data).digest()
  if (digest.byteLength !== SHA256_DIGEST_LENGTH) {
    throw new Error(`Unexpected SHA-256 digest length: ${digest.byteLength}`)
  }
  const out = new Uint8Array(SHA256_DIGEST_LENGTH)
  out.set(digest, 0)
  return out
}

export const NODE_PAIRED_E2EE_PRIMITIVES: PairedE2EEPrimitives = {
  generateKeyPair,
  deriveSharedKey,
  randomBytes: nodeRandomBytes,
  encodeBase64: (bytes) =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
  decodeBase64: (value) => {
    const buf = Buffer.from(value, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  },
  decodeCanonicalBase64: decodeNodeCanonicalBase64,
  decodeUtf8: (bytes) => TEXT_DECODER.decode(bytes),
  publicKeyFromBase64,
  publicKeyToBase64,
  sealLegacyText: encrypt,
  openLegacyText: decrypt,
  sealLegacyBinary: encryptBytes,
  openLegacyBinary: decryptBytes,
  sealAes256Gcm: sealNodeAes256Gcm,
  openAes256Gcm: openNodeAes256Gcm,
  verifyEd25519: verifyEd25519Detached,
  sha256: nodeSha256,
  deriveV2KeySchedule: deriveMobileE2EEV2KeySchedule
}
