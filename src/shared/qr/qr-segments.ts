// ISO/IEC 18004:2015 segment encoding, padding, and Reed-Solomon interleaving.

import {
  alphanumericValue,
  getBlocksCount,
  getDataCodewordsCount,
  getEccPerBlock,
  getRawDataModules,
  reedSolomonDivisor,
  reedSolomonRemainder,
  type QrEccIndex
} from './qr-tables'

const MODE_NUMERIC = 1
const MODE_ALPHANUMERIC = 2
const MODE_BYTE = 4

type SegmentMode = typeof MODE_NUMERIC | typeof MODE_ALPHANUMERIC | typeof MODE_BYTE

function charCountBits(mode: SegmentMode, version: number): number {
  const tier = version <= 9 ? 0 : version <= 26 ? 1 : 2
  switch (mode) {
    case MODE_NUMERIC:
      return tier === 0 ? 10 : tier === 1 ? 12 : 14
    case MODE_ALPHANUMERIC:
      return tier === 0 ? 9 : tier === 1 ? 11 : 13
    case MODE_BYTE:
      return tier === 0 ? 8 : 16
  }
}

/** Pure-TS UTF-8 encoder (matches TextEncoder with U+FFFD replacement for lone surrogates). */
function encodeUtf8(text: string): Uint8Array {
  const len = text.length
  // Pass 1: exact byte length (also fast-checks pure ASCII).
  let byteLen = 0
  let ascii = true
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) {
      byteLen += 1
    } else if (c < 0x800) {
      ascii = false
      byteLen += 2
    } else if (c >= 0xd800 && c <= 0xdbff) {
      ascii = false
      if (i + 1 < len) {
        const c2 = text.charCodeAt(i + 1)
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          byteLen += 4
          i += 1
          continue
        }
      }
      byteLen += 3
    } else {
      ascii = false
      byteLen += 3
    }
  }
  const out = new Uint8Array(byteLen)
  if (ascii) {
    for (let i = 0; i < len; i++) {
      out[i] = text.charCodeAt(i)
    }
    return out
  }
  let pos = 0
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) {
      out[pos++] = c
    } else if (c < 0x800) {
      out[pos++] = 0xc0 | (c >>> 6)
      out[pos++] = 0x80 | (c & 0x3f)
    } else if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 < len) {
        const c2 = text.charCodeAt(i + 1)
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          const cp = 0x10000 + (((c - 0xd800) << 10) | (c2 - 0xdc00))
          out[pos++] = 0xf0 | (cp >>> 18)
          out[pos++] = 0x80 | ((cp >>> 12) & 0x3f)
          out[pos++] = 0x80 | ((cp >>> 6) & 0x3f)
          out[pos++] = 0x80 | (cp & 0x3f)
          i += 1
          continue
        }
      }
      out[pos++] = 0xef
      out[pos++] = 0xbf
      out[pos++] = 0xbd
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      out[pos++] = 0xef
      out[pos++] = 0xbf
      out[pos++] = 0xbd
    } else {
      out[pos++] = 0xe0 | (c >>> 12)
      out[pos++] = 0x80 | ((c >>> 6) & 0x3f)
      out[pos++] = 0x80 | (c & 0x3f)
    }
  }
  return out
}

function detectMode(text: string): SegmentMode {
  let allNumeric = true
  let allAlnum = true
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch < 0x30 || ch > 0x39) {
      allNumeric = false
      if (alphanumericValue(ch) < 0) {
        allAlnum = false
        break
      }
    }
  }
  if (allNumeric) {
    return MODE_NUMERIC
  }
  return allAlnum ? MODE_ALPHANUMERIC : MODE_BYTE
}

function payloadBitLength(mode: SegmentMode, count: number): number {
  switch (mode) {
    case MODE_NUMERIC:
      return Math.floor(count / 3) * 10 + (count % 3 === 2 ? 7 : count % 3 === 1 ? 4 : 0)
    case MODE_ALPHANUMERIC:
      return Math.floor(count / 2) * 11 + (count % 2 === 1 ? 6 : 0)
    case MODE_BYTE:
      return count * 8
  }
}

class QrBitWriter {
  readonly bytes: Uint8Array
  bitOffset = 0

  constructor(byteCapacity: number) {
    this.bytes = new Uint8Array(byteCapacity)
  }

  appendBits(value: number, bitCount: number): void {
    for (let i = bitCount - 1; i >= 0; i--) {
      if (((value >>> i) & 1) !== 0) {
        const byteIdx = this.bitOffset >>> 3
        this.bytes[byteIdx] |= 1 << (7 - (this.bitOffset & 7))
      }
      this.bitOffset++
    }
  }
}

type EncodedQrCodewords = {
  readonly version: number
  readonly codewords: Uint8Array
}

export function encodeQrCodewords(text: string, eccIdx: QrEccIndex): EncodedQrCodewords {
  if (text.length === 0) {
    throw new Error('Empty QR code input')
  }
  const mode = detectMode(text)
  const utf8 = mode === MODE_BYTE ? encodeUtf8(text) : null
  const count = utf8 !== null ? utf8.length : text.length
  const payloadBits = payloadBitLength(mode, count)

  let version = 0
  let dataCapacityBytes = 0
  for (let v = 1; v <= 40; v++) {
    const capBytes = getDataCodewordsCount(v, eccIdx)
    const totalBits = 4 + charCountBits(mode, v) + payloadBits
    if (totalBits <= capBytes * 8) {
      version = v
      dataCapacityBytes = capBytes
      break
    }
  }
  if (version === 0) {
    throw new Error('Data too long for QR code')
  }

  const writer = new QrBitWriter(dataCapacityBytes)
  writer.appendBits(mode, 4)
  writer.appendBits(count, charCountBits(mode, version))
  if (mode === MODE_NUMERIC) {
    let i = 0
    while (i + 3 <= count) {
      const val =
        (text.charCodeAt(i) - 0x30) * 100 +
        (text.charCodeAt(i + 1) - 0x30) * 10 +
        (text.charCodeAt(i + 2) - 0x30)
      writer.appendBits(val, 10)
      i += 3
    }
    if (count - i === 2) {
      const val = (text.charCodeAt(i) - 0x30) * 10 + (text.charCodeAt(i + 1) - 0x30)
      writer.appendBits(val, 7)
    } else if (count - i === 1) {
      writer.appendBits(text.charCodeAt(i) - 0x30, 4)
    }
  } else if (mode === MODE_ALPHANUMERIC) {
    let i = 0
    while (i + 2 <= count) {
      const val =
        alphanumericValue(text.charCodeAt(i)) * 45 + alphanumericValue(text.charCodeAt(i + 1))
      writer.appendBits(val, 11)
      i += 2
    }
    if (i < count) {
      writer.appendBits(alphanumericValue(text.charCodeAt(i)), 6)
    }
  } else if (utf8 !== null) {
    for (let i = 0; i < utf8.length; i++) {
      writer.appendBits(utf8[i]!, 8)
    }
  }

  const capacityBits = dataCapacityBytes * 8
  const terminatorLen = Math.min(4, capacityBits - writer.bitOffset)
  writer.appendBits(0, terminatorLen)
  const remBits = writer.bitOffset & 7
  if (remBits !== 0) {
    writer.appendBits(0, 8 - remBits)
  }
  let padIndex = writer.bitOffset >>> 3
  let padByte = 0xec
  while (padIndex < dataCapacityBytes) {
    writer.bytes[padIndex++] = padByte
    padByte = padByte === 0xec ? 0x11 : 0xec
  }

  return {
    version,
    codewords: addEccAndInterleave(writer.bytes, version, eccIdx)
  }
}

function addEccAndInterleave(data: Uint8Array, version: number, eccIdx: QrEccIndex): Uint8Array {
  const numBlocks = getBlocksCount(version, eccIdx)
  const blockEccLen = getEccPerBlock(version, eccIdx)
  const rawCodewords = Math.floor(getRawDataModules(version) / 8)
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks)
  const shortBlockLen = Math.floor(rawCodewords / numBlocks)
  const shortDataLen = shortBlockLen - blockEccLen
  const longDataLen = shortDataLen + 1

  const divisor = reedSolomonDivisor(blockEccLen)
  const eccScratch = new Uint8Array(blockEccLen)
  const result = new Uint8Array(rawCodewords)
  const dataOutTotal = data.length

  let dataOffset = 0
  for (let block = 0; block < numBlocks; block++) {
    const blockDataLen = block < numShortBlocks ? shortDataLen : longDataLen
    // Interleave data codewords into result directly.
    for (let j = 0; j < shortDataLen; j++) {
      result[j * numBlocks + block] = data[dataOffset + j]!
    }
    if (blockDataLen === longDataLen) {
      result[shortDataLen * numBlocks + (block - numShortBlocks)] = data[dataOffset + shortDataLen]!
    }
    // Compute Reed-Solomon ECC and interleave into result.
    reedSolomonRemainder(data, dataOffset, blockDataLen, divisor, eccScratch)
    for (let j = 0; j < blockEccLen; j++) {
      result[dataOutTotal + j * numBlocks + block] = eccScratch[j]!
    }
    dataOffset += blockDataLen
  }

  return result
}
