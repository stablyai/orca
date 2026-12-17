import { decodeLegacySingleByteCodepage } from './legacy-single-byte-codepages'

const DECODE_CHUNK_BYTES = 256 * 1024
const UTF8_BOM = [0xef, 0xbb, 0xbf] as const
const UTF16_LE_BOM = [0xff, 0xfe] as const
const UTF16_BE_BOM = [0xfe, 0xff] as const
const UTF32_LE_BOM = [0xff, 0xfe, 0, 0] as const

const WHATWG_DECODER_LABELS: Readonly<Partial<Record<string, string>>> = {
  utf16le: 'utf-16le',
  utf16be: 'utf-16be',
  gbk: 'gbk',
  gb18030: 'gb18030',
  gb2312: 'gb18030',
  big5: 'big5',
  cp950: 'big5',
  big5hkscs: 'big5',
  shiftjis: 'shift_jis',
  eucjp: 'euc-jp',
  euckr: 'euc-kr',
  windows1250: 'windows-1250',
  windows1251: 'windows-1251',
  windows1252: 'windows-1252',
  windows1253: 'windows-1253',
  windows1254: 'windows-1254',
  windows1255: 'windows-1255',
  windows1256: 'windows-1256',
  windows1257: 'windows-1257',
  windows1258: 'windows-1258',
  windows874: 'windows-874',
  iso88592: 'iso-8859-2',
  iso88593: 'iso-8859-3',
  iso88594: 'iso-8859-4',
  iso88595: 'iso-8859-5',
  iso88596: 'iso-8859-6',
  iso88597: 'iso-8859-7',
  iso88598: 'iso-8859-8',
  iso88599: 'windows-1254',
  iso885910: 'iso-8859-10',
  iso885911: 'windows-874',
  iso885913: 'iso-8859-13',
  iso885914: 'iso-8859-14',
  iso885915: 'iso-8859-15',
  iso885916: 'iso-8859-16',
  macroman: 'macintosh',
  macintosh: 'macintosh',
  cp866: 'ibm866',
  ibm866: 'ibm866',
  koi8r: 'koi8-r',
  koi8u: 'koi8-u'
}

export function beginsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) {
    return false
  }
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) {
      return false
    }
  }
  return true
}

export function beginsWithUtf8Bom(bytes: Uint8Array): boolean {
  return beginsWithBytes(bytes, UTF8_BOM)
}

export function beginsWithUtf32LeBom(bytes: Uint8Array): boolean {
  return beginsWithBytes(bytes, UTF32_LE_BOM)
}

export function utf16BomEncoding(bytes: Uint8Array): 'utf16le' | 'utf16be' | undefined {
  if (beginsWithBytes(bytes, UTF16_LE_BOM) && !beginsWithUtf32LeBom(bytes)) {
    return 'utf16le'
  }
  if (beginsWithBytes(bytes, UTF16_BE_BOM)) {
    return 'utf16be'
  }
  return undefined
}

export function decodeStrictUtf8Text(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return undefined
  }
}

async function decodeStrictUtf8TextAsync(
  bytes: Uint8Array,
  yieldToEventLoop: () => Promise<void>
): Promise<string | undefined> {
  if (bytes.length <= DECODE_CHUNK_BYTES) {
    return decodeStrictUtf8Text(bytes)
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const chunks: string[] = []
    for (let offset = 0; offset < bytes.length; offset += DECODE_CHUNK_BYTES) {
      await yieldToEventLoop()
      const limit = Math.min(offset + DECODE_CHUNK_BYTES, bytes.length)
      chunks.push(decoder.decode(bytes.subarray(offset, limit), { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } catch {
    return undefined
  }
}

export function decodeUtf8TextLossy(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

export async function decodeTextWithEncoding(
  bytes: Uint8Array,
  encoding: string,
  yieldToEventLoop: () => Promise<void> = async () => {}
): Promise<string | undefined> {
  if (encoding === 'iso88591') {
    return decodeLatin1(bytes)
  }

  const whatwgLabel = WHATWG_DECODER_LABELS[encoding]
  if (!whatwgLabel) {
    return await decodeLegacySingleByteCodepage(bytes, encoding, yieldToEventLoop)
  }

  const expandEuros = (whatwgLabel === 'gbk' || whatwgLabel === 'gb18030') && bytes.includes(0x80)
  let decoded: string
  try {
    const decoder = new TextDecoder(whatwgLabel, { fatal: true })
    if (bytes.length <= DECODE_CHUNK_BYTES) {
      decoded = decoder.decode(
        expandEuros ? expandLoneGbkEuros(bytes, 0, bytes.length).chunk : bytes
      )
    } else {
      const chunks: string[] = []
      for (let offset = 0; offset < bytes.length;) {
        await yieldToEventLoop()
        const limit = Math.min(offset + DECODE_CHUNK_BYTES, bytes.length)
        const { chunk, end } = expandEuros
          ? expandLoneGbkEuros(bytes, offset, limit)
          : { chunk: bytes.subarray(offset, limit), end: limit }
        chunks.push(decoder.decode(chunk, { stream: true }))
        offset = end
      }
      chunks.push(decoder.decode())
      decoded = chunks.join('')
    }
  } catch {
    return undefined
  }
  return decoded.includes('\uFFFD') || decoded.includes('\0') ? undefined : decoded
}

export function decodeTextWithEncodingSync(
  bytes: Uint8Array,
  encoding: string
): string | undefined {
  if (encoding === 'iso88591') {
    return decodeLatin1(bytes)
  }
  const whatwgLabel = WHATWG_DECODER_LABELS[encoding]
  if (!whatwgLabel) {
    return undefined
  }
  const expandEuros = (whatwgLabel === 'gbk' || whatwgLabel === 'gb18030') && bytes.includes(0x80)
  let decoded: string
  try {
    const decoder = new TextDecoder(whatwgLabel, { fatal: true })
    if (bytes.length <= DECODE_CHUNK_BYTES) {
      decoded = decoder.decode(
        expandEuros ? expandLoneGbkEuros(bytes, 0, bytes.length).chunk : bytes
      )
    } else {
      const chunks: string[] = []
      for (let offset = 0; offset < bytes.length;) {
        const limit = Math.min(offset + DECODE_CHUNK_BYTES, bytes.length)
        const { chunk, end } = expandEuros
          ? expandLoneGbkEuros(bytes, offset, limit)
          : { chunk: bytes.subarray(offset, limit), end: limit }
        chunks.push(decoder.decode(chunk, { stream: true }))
        offset = end
      }
      chunks.push(decoder.decode())
      decoded = chunks.join('')
    }
  } catch {
    return undefined
  }
  return decoded.includes('\uFFFD') || decoded.includes('\0') ? undefined : decoded
}

/** Browser-safe fallback for legacy text: strict GB18030 covers GB2312/GBK/GB18030. */
export function decodeLegacyTextBytesSync(bytes: Uint8Array): string | undefined {
  if (beginsWithUtf8Bom(bytes) || utf16BomEncoding(bytes)) {
    return undefined
  }
  return decodeTextWithEncodingSync(bytes, 'gb18030')
}

export function decodeTextFileBytesSync(bytes: Uint8Array): {
  content: string
  decodedLegacy: boolean
} {
  const utf8 = decodeStrictUtf8Text(bytes)
  if (utf8 !== undefined) {
    return { content: utf8, decodedLegacy: false }
  }
  const legacy = decodeLegacyTextBytesSync(bytes)
  if (legacy !== undefined) {
    return { content: legacy, decodedLegacy: true }
  }
  return { content: decodeUtf8TextLossy(bytes), decodedLegacy: false }
}

/** Browser-safe fallback that yields while decoding large buffers. */
export async function decodeTextFileBytes(
  bytes: Uint8Array,
  yieldToEventLoop: () => Promise<void>
): Promise<{ content: string; decodedLegacy: boolean }> {
  const utf8 = await decodeStrictUtf8TextAsync(bytes, yieldToEventLoop)
  if (utf8 !== undefined) {
    return { content: utf8, decodedLegacy: false }
  }
  const legacy =
    beginsWithUtf8Bom(bytes) || utf16BomEncoding(bytes)
      ? undefined
      : await decodeTextWithEncoding(bytes, 'gb18030', yieldToEventLoop)
  if (legacy !== undefined) {
    return { content: legacy, decodedLegacy: true }
  }
  return { content: decodeUtf8TextLossy(bytes), decodedLegacy: false }
}

function decodeLatin1(bytes: Uint8Array): string | undefined {
  let decoded = ''
  for (const byte of bytes) {
    if (byte === 0) {
      return undefined
    }
    decoded += String.fromCharCode(byte)
  }
  return decoded
}

function gbkCharacterWidth(bytes: Uint8Array, index: number): number {
  const byte = bytes[index]!
  if (byte < 0x81 || byte === 0xff) {
    return 1
  }
  const next = bytes[index + 1]
  // A 0x30-0x39 second byte starts a four-byte sequence; 0x40-0xFE except 0x7F is a two-byte trail.
  return next !== undefined && next >= 0x30 && next <= 0x39
    ? 4
    : next !== undefined && next >= 0x40 && next !== 0x7f && next !== 0xff
      ? 2
      : 1
}

// Electron's ICU rejects the lone 0x80 that CP936 and WHATWG read as the euro sign, so respell it as GB18030's A2 E3.
// Walks whole characters so a 0x80 trail byte stays put; `end` is the first boundary at or past `limit`.
function expandLoneGbkEuros(
  bytes: Uint8Array,
  start: number,
  limit: number
): { chunk: Uint8Array; end: number } {
  let index = start
  let euroCount = 0
  while (index < limit) {
    if (bytes[index] === 0x80) {
      euroCount++
    }
    index += gbkCharacterWidth(bytes, index)
  }
  const end = Math.min(index, bytes.length)
  if (euroCount === 0) {
    return { chunk: bytes.subarray(start, end), end }
  }
  const chunk = new Uint8Array(end - start + euroCount)
  let written = 0
  index = start
  while (index < end) {
    const byte = bytes[index]!
    if (byte === 0x80) {
      chunk[written++] = 0xa2
      chunk[written++] = 0xe3
      index++
      continue
    }
    const width = gbkCharacterWidth(bytes, index)
    for (let offset = 0; offset < width && index + offset < end; offset++) {
      chunk[written++] = bytes[index + offset]!
    }
    index += width
  }
  return { chunk: chunk.subarray(0, written), end }
}
