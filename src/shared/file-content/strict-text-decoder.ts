import { yieldToEventLoop } from '../concurrency/event-loop-yield'

const DECODE_CHUNK_BYTES = 256 * 1024

export async function decodeStrictText(
  bytes: Uint8Array,
  whatwgLabel: string
): Promise<string | undefined> {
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

// Electron's ICU rejects the lone 0x80 that CP936 and WHATWG read as €, so respell it as GB18030's A2 E3.
// Walks whole characters so a 0x80 trail byte stays put; `end` is the first boundary at or past `limit`.
function expandLoneGbkEuros(
  bytes: Uint8Array,
  start: number,
  limit: number
): { chunk: Uint8Array; end: number } {
  const euros: number[] = []
  let index = start
  while (index < limit) {
    const byte = bytes[index]
    if (byte === 0x80) {
      euros.push(index)
    }
    if (byte < 0x81 || byte === 0xff) {
      index++
      continue
    }
    const next = bytes[index + 1]
    // A 0x30-0x39 second byte starts a four-byte sequence; 0x40-0xFE except 0x7F is a two-byte trail.
    index +=
      next >= 0x30 && next <= 0x39 ? 4 : next >= 0x40 && next !== 0x7f && next !== 0xff ? 2 : 1
  }
  const end = Math.min(index, bytes.length)
  if (euros.length === 0) {
    return { chunk: bytes.subarray(start, end), end }
  }
  const chunk = new Uint8Array(end - start + euros.length)
  let written = 0
  let nextEuro = 0
  for (let read = start; read < end; read++) {
    if (read === euros[nextEuro]) {
      chunk[written++] = 0xa2
      chunk[written++] = 0xe3
      nextEuro++
    } else {
      chunk[written++] = bytes[read]
    }
  }
  return { chunk, end }
}
