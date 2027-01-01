import { getUtf8ChunkEndIndex, measureUtf8ByteLength } from '../../text/utf8-byte-limits'

const BROWSER_TEXT_INSERT_CHUNK_BYTES = 64 * 1024

export function* iterateBrowserTextInsertionChunks(
  text: string,
  maxChunkBytes = BROWSER_TEXT_INSERT_CHUNK_BYTES
): Generator<string> {
  if (text.length === 0) {
    return
  }
  const normalizedMax = Number.isFinite(maxChunkBytes) && maxChunkBytes > 0 ? maxChunkBytes : 1
  const measurement = measureUtf8ByteLength(text, { stopAfterBytes: normalizedMax })
  if (!measurement.exceededLimit) {
    yield text
    return
  }

  let startIndex = 0
  while (startIndex < text.length) {
    let endIndex = getUtf8ChunkEndIndex(text, startIndex, normalizedMax)
    if (endIndex > startIndex + 1 && text[endIndex - 1] === '\r' && text[endIndex] === '\n') {
      endIndex -= 1
    }
    yield text.slice(startIndex, endIndex)
    startIndex = endIndex
  }
}
