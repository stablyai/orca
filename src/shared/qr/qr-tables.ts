// ISO/IEC 18004:2015 QR Code tables and GF(256) Reed-Solomon arithmetic.

export type QrEccLevel = 'L' | 'M' | 'Q' | 'H'
export type QrEccIndex = 0 | 1 | 2 | 3

export function eccLevelToIndex(level: QrEccLevel): QrEccIndex {
  switch (level) {
    case 'L':
      return 0
    case 'M':
      return 1
    case 'Q':
      return 2
    case 'H':
      return 3
  }
}

// ISO/IEC 18004 Table 12 format indicator bits for [L, M, Q, H].
export const ECC_FORMAT_BITS = new Uint8Array([1, 0, 3, 2])

// ISO/IEC 18004 Table 9: number of error-correction blocks for versions 1..40 (4 entries/version: L, M, Q, H).
const EC_BLOCKS = new Uint8Array([
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 1, 2, 2, 4, 1, 2, 4, 4, 2, 4, 4, 4, 2, 4, 6, 5, 2, 4, 6, 6, 2,
  5, 8, 8, 4, 5, 8, 8, 4, 5, 8, 11, 4, 8, 10, 11, 4, 9, 12, 16, 4, 9, 16, 16, 6, 10, 12, 18, 6, 10,
  17, 16, 6, 11, 16, 19, 6, 13, 18, 21, 7, 14, 21, 25, 8, 16, 20, 25, 8, 17, 23, 25, 9, 17, 23, 34,
  9, 18, 25, 30, 10, 20, 27, 32, 12, 21, 29, 35, 12, 23, 34, 37, 12, 25, 34, 40, 13, 26, 35, 42, 14,
  28, 38, 45, 15, 29, 40, 48, 16, 31, 43, 51, 17, 33, 45, 54, 18, 35, 48, 57, 19, 37, 51, 60, 19,
  38, 53, 63, 20, 40, 56, 66, 21, 43, 59, 70, 22, 45, 62, 74, 24, 47, 65, 77, 25, 49, 68, 81
])

// ISO/IEC 18004 Table 9: ECC codewords per block for versions 1..40 (4 entries/version: L, M, Q, H).
const ECC_PER_BLOCK = new Uint8Array([
  7, 10, 13, 17, 10, 16, 22, 28, 15, 26, 18, 22, 20, 18, 26, 16, 26, 24, 18, 22, 18, 16, 24, 28, 20,
  18, 18, 26, 24, 22, 22, 26, 30, 22, 20, 24, 18, 26, 24, 28, 20, 30, 28, 24, 24, 22, 26, 28, 26,
  22, 24, 22, 30, 24, 20, 24, 22, 24, 30, 24, 24, 28, 24, 30, 28, 28, 28, 28, 30, 26, 28, 28, 28,
  26, 26, 26, 28, 26, 30, 28, 28, 26, 28, 30, 28, 28, 30, 24, 30, 28, 30, 30, 30, 28, 30, 30, 26,
  28, 30, 30, 28, 28, 28, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30,
  28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30,
  28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30, 30, 28, 30, 30
])

export function getBlocksCount(version: number, eccIdx: QrEccIndex): number {
  return EC_BLOCKS[(version - 1) * 4 + eccIdx]!
}

export function getEccPerBlock(version: number, eccIdx: QrEccIndex): number {
  return ECC_PER_BLOCK[(version - 1) * 4 + eccIdx]!
}

export function getTotalModules(version: number): number {
  return version * 4 + 17
}

export function getRawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (version >= 7) {
      result -= 36
    }
  }
  return result
}

export function getDataCodewordsCount(version: number, eccIdx: QrEccIndex): number {
  const totalCodewords = Math.floor(getRawDataModules(version) / 8)
  const eccTotal = getBlocksCount(version, eccIdx) * getEccPerBlock(version, eccIdx)
  return totalCodewords - eccTotal
}

export function getAlignmentPositions(version: number): Int32Array {
  if (version === 1) {
    return new Int32Array(0)
  }
  const numAlign = Math.floor(version / 7) + 2
  const size = version * 4 + 17
  const step = version === 32 ? 26 : Math.ceil((size - 13) / (numAlign * 2 - 2)) * 2
  const coords = new Int32Array(numAlign)
  coords[0] = 6
  for (let i = numAlign - 1, pos = size - 7; i >= 1; i--, pos -= step) {
    coords[i] = pos
  }
  return coords
}

// ISO/IEC 18004 Table 5 alphanumeric charset: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:"
const ALPHANUMERIC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:'
const ALPHANUMERIC_TABLE = new Int8Array(128).fill(-1)
for (let i = 0; i < ALPHANUMERIC_CHARS.length; i++) {
  ALPHANUMERIC_TABLE[ALPHANUMERIC_CHARS.charCodeAt(i)] = i
}

export function alphanumericValue(charCode: number): number {
  return charCode < 128 ? ALPHANUMERIC_TABLE[charCode]! : -1
}

// GF(256) exp/log tables for primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_EXP[i + 255] = x
    GF_LOG[x] = i
    x <<= 1
    if ((x & 0x100) !== 0) {
      x ^= 0x11d
    }
  }
  GF_EXP[510] = 1
}

function gfMultiply(x: number, y: number): number {
  return x === 0 || y === 0 ? 0 : GF_EXP[GF_LOG[x]! + GF_LOG[y]!]!
}

const divisorCache: (Uint8Array | undefined)[] = []

export function reedSolomonDivisor(degree: number): Uint8Array {
  const cached = divisorCache[degree]
  if (cached !== undefined) {
    return cached
  }
  const result = new Uint8Array(degree)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j]!, root)
      if (j + 1 < degree) {
        result[j] ^= result[j + 1]!
      }
    }
    root = gfMultiply(root, 0x02)
  }
  divisorCache[degree] = result
  return result
}

export function reedSolomonRemainder(
  data: Uint8Array,
  offset: number,
  length: number,
  divisor: Uint8Array,
  out: Uint8Array
): void {
  const degree = divisor.length
  out.fill(0)
  for (let i = 0; i < length; i++) {
    const factor = data[offset + i]! ^ out[0]!
    if (factor === 0) {
      for (let j = 0; j < degree - 1; j++) {
        out[j] = out[j + 1]!
      }
      out[degree - 1] = 0
    } else {
      const logFactor = GF_LOG[factor]!
      for (let j = 0; j < degree - 1; j++) {
        const d = divisor[j]!
        out[j] = out[j + 1]! ^ (d === 0 ? 0 : GF_EXP[GF_LOG[d]! + logFactor]!)
      }
      const dLast = divisor[degree - 1]!
      out[degree - 1] = dLast === 0 ? 0 : GF_EXP[GF_LOG[dLast]! + logFactor]!
    }
  }
}
