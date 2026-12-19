export type Utf8ByteLengthMeasurement = {
  byteLength: number
  exceededLimit: boolean
}

export type Utf8TextTail = {
  text: string
  bytes: number
}

/** Pair charCodeAt units explicitly: optimized V8 codePointAt can read beyond a sliced string’s trailing high surrogate, overcounting UTF-8 by one byte. */
export function readUtf8CodePointAt(text: string, index: number): number {
  const leadUnit = text.charCodeAt(index)
  if (leadUnit < 0xd800 || leadUnit > 0xdbff || index + 1 >= text.length) {
    return leadUnit
  }
  const trailUnit = text.charCodeAt(index + 1)
  if (trailUnit < 0xdc00 || trailUnit > 0xdfff) {
    return leadUnit
  }
  return (leadUnit - 0xd800) * 0x400 + (trailUnit - 0xdc00) + 0x10000
}

const NON_ASCII = /[\u0080-\uffff]/

export function measureUtf8ByteLength(
  text: string,
  options: { stopAfterBytes?: number } = {}
): Utf8ByteLengthMeasurement {
  const stopAfterBytes = options.stopAfterBytes
  if (text.length >= 128 && stopAfterBytes === undefined && !NON_ASCII.test(text)) {
    return { byteLength: text.length, exceededLimit: false }
  }
  const limit = Number.isFinite(stopAfterBytes) ? (stopAfterBytes ?? Infinity) : Infinity
  let byteLength = 0
  for (let index = 0; index < text.length; index += 1) {
    const codePoint = readUtf8CodePointAt(text, index)
    byteLength += getUtf8ByteLengthForCodePoint(codePoint)
    if (byteLength > limit) {
      return { byteLength, exceededLimit: true }
    }
    if (codePoint > 0xffff) {
      index += 1
    }
  }
  return { byteLength, exceededLimit: false }
}

export function getUtf8ByteLength(text: string): number {
  return measureUtf8ByteLength(text).byteLength
}

// encodeInto checks scrollback limits natively and stops at destination capacity; unread units mean overflow. Reuse scratch up to the cap.
const MAX_UTF8_SCRATCH_BYTES = 1024 * 1024
const utf8Encoder = new TextEncoder()
let utf8Scratch = new Uint8Array(0)

function encodedPrefixLength(text: string, maxBytes: number): number {
  if (utf8Scratch.length < maxBytes) {
    const capacity = Math.min(MAX_UTF8_SCRATCH_BYTES, Math.max(maxBytes, utf8Scratch.length * 2))
    utf8Scratch = new Uint8Array(capacity)
  }
  return utf8Encoder.encodeInto(text, utf8Scratch.subarray(0, maxBytes)).read
}

export function isUtf8ByteLengthWithinLimit(text: string, maxBytes: number): boolean {
  if (text.length === 0) {
    return true
  }
  if (text.length > maxBytes) {
    return false
  }
  // UTF-8 needs at most three bytes per UTF-16 unit, including unpaired surrogates.
  if (text.length * 3 <= maxBytes) {
    return true
  }
  if (Number.isSafeInteger(maxBytes) && maxBytes <= MAX_UTF8_SCRATCH_BYTES) {
    return encodedPrefixLength(text, maxBytes) === text.length
  }
  return !measureUtf8ByteLength(text, { stopAfterBytes: maxBytes }).exceededLimit
}

export function clampUtf8TextTail(text: string, maxBytes: number): Utf8TextTail {
  if (!text || maxBytes <= 0) {
    return { text: '', bytes: 0 }
  }

  if (maxBytes >= 128 && Number.isSafeInteger(maxBytes)) {
    const tail = text.slice(-maxBytes)
    if (!NON_ASCII.test(tail)) {
      return { text: tail, bytes: tail.length }
    }
  }
  let start = text.length
  let bytes = 0
  while (start > 0) {
    const previous = getPreviousUtf8CodePoint(text, start)
    if (previous.bytes > maxBytes || bytes + previous.bytes > maxBytes) {
      break
    }
    bytes += previous.bytes
    start = previous.start
    if (bytes >= maxBytes) {
      break
    }
  }
  return { text: text.slice(start), bytes }
}

export function clampUtf8TextPrefix(text: string, maxBytes: number): string {
  if (!text || maxBytes <= 0) {
    return ''
  }
  if (text.length * 3 <= maxBytes) {
    return text
  }
  if (maxBytes >= 128 && Number.isSafeInteger(maxBytes) && maxBytes <= MAX_UTF8_SCRATCH_BYTES) {
    return text.slice(0, encodedPrefixLength(text, maxBytes))
  }
  let bytes = 0
  let end = 0
  while (end < text.length) {
    const codePoint = readUtf8CodePointAt(text, end)
    const codePointBytes = getUtf8ByteLengthForCodePoint(codePoint)
    if (bytes + codePointBytes > maxBytes) {
      break
    }
    bytes += codePointBytes
    end += codePoint > 0xffff ? 2 : 1
  }
  return end === text.length ? text : text.slice(0, end)
}

export function getUtf8ChunkEndIndex(text: string, startIndex: number, maxBytes: number): number {
  let bytes = 0
  if (
    Number.isSafeInteger(startIndex) &&
    startIndex >= 0 &&
    startIndex < text.length &&
    Number.isSafeInteger(maxBytes) &&
    maxBytes >= 128 &&
    maxBytes <= MAX_UTF8_SCRATCH_BYTES
  ) {
    if ((text.length - startIndex) * 3 <= maxBytes) {
      return text.length
    }
    // One extra unit lets the encoder see pairs straddling the byte ceiling.
    const part = text.slice(startIndex, startIndex + maxBytes + 1)
    return startIndex + encodedPrefixLength(part, maxBytes)
  }
  let endIndex = startIndex
  while (endIndex < text.length) {
    const codePoint = readUtf8CodePointAt(text, endIndex)
    const codePointBytes = getUtf8ByteLengthForCodePoint(codePoint)
    if (bytes > 0 && bytes + codePointBytes > maxBytes) {
      break
    }
    bytes += codePointBytes
    endIndex += codePoint > 0xffff ? 2 : 1
  }
  return endIndex
}

export function getUtf8ByteLengthForCodePoint(codePoint: number): number {
  if (codePoint <= 0x7f) {
    return 1
  }
  if (codePoint <= 0x7ff) {
    return 2
  }
  if (codePoint <= 0xffff) {
    return 3
  }
  return 4
}

function getPreviousUtf8CodePoint(
  text: string,
  endIndex: number
): { start: number; bytes: number } {
  let start = endIndex - 1
  const codeUnit = text.charCodeAt(start)
  const isLowSurrogate = codeUnit >= 0xdc00 && codeUnit <= 0xdfff
  if (isLowSurrogate && start > 0) {
    const previous = text.charCodeAt(start - 1)
    if (previous >= 0xd800 && previous <= 0xdbff) {
      start -= 1
    }
  }
  return {
    start,
    bytes: getUtf8ByteLengthForCodePoint(readUtf8CodePointAt(text, start))
  }
}

export function countTrailingIncompleteUtf8Bytes(buf: Uint8Array): number {
  const len = buf.length
  const maxCheck = Math.min(len, 3)
  for (let back = 1; back <= maxCheck; back += 1) {
    const byte = buf[len - back]
    if ((byte & 0xc0) === 0x80) {
      continue
    }
    let expected = 1
    if ((byte & 0xe0) === 0xc0) {
      expected = 2
    } else if ((byte & 0xf0) === 0xe0) {
      expected = 3
    } else if ((byte & 0xf8) === 0xf0) {
      expected = 4
    }
    return back < expected ? back : 0
  }
  return 0
}
