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

/**
 * Decodes canonical padded standard base64 of exact `byteLength` bytes without `Buffer`, `atob`,
 * or `btoa` so desktop, CLI, browser, and Hermes share one strict validation path.
 */
export function decodeCanonicalBase64Fixed(
  value: unknown,
  byteLength: number,
  maxEncodedLength?: number
): Uint8Array | null {
  if (typeof value !== 'string' || !Number.isInteger(byteLength) || byteLength < 0) {
    return null
  }
  const maxEncoded = maxEncodedLength ?? 0x3ffffffc
  if (!(maxEncoded >= 0)) {
    return null
  }
  if (byteLength === 0) {
    return value.length === 0 ? new Uint8Array(0) : null
  }
  const expectedLength = Math.ceil(byteLength / 3) * 4
  if (!(expectedLength <= maxEncoded) || value.length !== expectedLength) {
    return null
  }
  const expectedLen = expectedLength | 0
  const remainder = (byteLength % 3) | 0
  const padding = (remainder === 0 ? 0 : 3 - remainder) | 0
  if (padding >= 1 && value.charCodeAt(expectedLen - 1) !== 61) {
    return null
  }
  if (padding === 2 && value.charCodeAt(expectedLen - 2) !== 61) {
    return null
  }

  const out = new Uint8Array(byteLength | 0)
  const fullGroupsEnd = (padding === 0 ? expectedLen : expectedLen - 4) | 0
  let outIndex = 0
  for (let i = 0; i < fullGroupsEnd; i += 4) {
    const c0 = value.charCodeAt(i)
    const c1 = value.charCodeAt(i + 1)
    const c2 = value.charCodeAt(i + 2)
    const c3 = value.charCodeAt(i + 3)
    if ((c0 | c1 | c2 | c3) >= 128) {
      return null
    }
    const v0 = BASE64_DECODE_TABLE[c0]! | 0
    const v1 = BASE64_DECODE_TABLE[c1]! | 0
    const v2 = BASE64_DECODE_TABLE[c2]! | 0
    const v3 = BASE64_DECODE_TABLE[c3]! | 0
    if ((v0 | v1 | v2 | v3) < 0) {
      return null
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    out[outIndex++] = (triple >>> 16) & 0xff
    out[outIndex++] = (triple >>> 8) & 0xff
    out[outIndex++] = triple & 0xff
  }

  if (padding === 2) {
    const c0 = value.charCodeAt(fullGroupsEnd)
    const c1 = value.charCodeAt(fullGroupsEnd + 1)
    if ((c0 | c1) >= 128) {
      return null
    }
    const v0 = BASE64_DECODE_TABLE[c0]! | 0
    const v1 = BASE64_DECODE_TABLE[c1]! | 0
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) {
      return null
    }
    out[outIndex] = (v0 << 2) | (v1 >>> 4)
  } else if (padding === 1) {
    const c0 = value.charCodeAt(fullGroupsEnd)
    const c1 = value.charCodeAt(fullGroupsEnd + 1)
    const c2 = value.charCodeAt(fullGroupsEnd + 2)
    if ((c0 | c1 | c2) >= 128) {
      return null
    }
    const v0 = BASE64_DECODE_TABLE[c0]! | 0
    const v1 = BASE64_DECODE_TABLE[c1]! | 0
    const v2 = BASE64_DECODE_TABLE[c2]! | 0
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) {
      return null
    }
    out[outIndex++] = (v0 << 2) | (v1 >>> 4)
    out[outIndex] = ((v1 & 0x0f) << 4) | (v2 >>> 2)
  }

  return out
}
