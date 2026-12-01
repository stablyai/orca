import nacl from 'tweetnacl'
import {
  decrypt,
  decryptBytes,
  deriveSharedKey,
  encrypt,
  encryptBytes,
  generateKeyPair,
  publicKeyFromBase64,
  publicKeyToBase64
} from './e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from './mobile-e2ee-v2-node-key-schedule'
import type { PairedE2EEPrimitives } from '../paired-e2ee-primitives'

const TEXT_DECODER = new TextDecoder()
const BASE64_DECODE_TABLE = new Int8Array(128).fill(-1)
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

export const NODE_PAIRED_E2EE_PRIMITIVES: PairedE2EEPrimitives = {
  generateKeyPair,
  deriveSharedKey,
  randomBytes: (length) => nacl.randomBytes(length),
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
  deriveV2KeySchedule: deriveMobileE2EEV2KeySchedule
}
