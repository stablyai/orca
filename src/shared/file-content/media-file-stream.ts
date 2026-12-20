/** A host streams a file's bytes ahead of the reader's acks: raw frames, or base64 `data` events for a client that can't take frames. */

/** A multiple of three, so every frame but the last encodes to base64 without padding. */
export const MEDIA_FILE_STREAM_FRAME_BYTES = Math.floor((256 * 1024) / 3) * 3
/** Released phone shells end a stream holding 4 MiB of unread events; this stays under it as base64. */
export const MEDIA_FILE_STREAM_PHONE_WINDOW_BYTES = 8 * MEDIA_FILE_STREAM_FRAME_BYTES
export const MEDIA_FILE_STREAM_WINDOW_BYTES = 16 * MEDIA_FILE_STREAM_FRAME_BYTES

export const MEDIA_FILE_STREAM_ACK_METHOD = 'files.readStreamAck'
const STREAM_METHODS: ReadonlySet<string> = new Set([
  'files.readStream',
  'files.readTerminalArtifactStream'
])

// Distinct from every other leading byte on these sockets (terminal, screencast, channel, gzip).
const FRAME_KIND = 0x66
const HEADER_BYTES = 13

export type MediaFileStreamVersion = { size: number; mtime: number; ctime?: number }

export type MediaFileStreamEvent =
  | ({ type: 'start' } & MediaFileStreamVersion)
  | { type: 'data'; offset: number; contentBase64: string }
  | { type: 'end' }

export type MediaFileStreamFrame = { streamId: number; offset: number; bytes: Uint8Array }

export function encodeMediaFileStreamFrame(frame: MediaFileStreamFrame): Uint8Array<ArrayBuffer> {
  const encoded = new Uint8Array(HEADER_BYTES + frame.bytes.byteLength)
  const header = new DataView(encoded.buffer)
  header.setUint8(0, FRAME_KIND)
  header.setUint32(1, frame.streamId, true)
  header.setFloat64(5, frame.offset, true)
  encoded.set(frame.bytes, HEADER_BYTES)
  return encoded
}

/** Null for any other binary frame. */
export function decodeMediaFileStreamFrame(encoded: Uint8Array): MediaFileStreamFrame | null {
  if (encoded.byteLength <= HEADER_BYTES || encoded[0] !== FRAME_KIND) {
    return null
  }
  const header = new DataView(encoded.buffer, encoded.byteOffset, HEADER_BYTES)
  const offset = header.getFloat64(5, true)
  return Number.isSafeInteger(offset) && offset >= 0
    ? { streamId: header.getUint32(1, true), offset, bytes: encoded.subarray(HEADER_BYTES) }
    : null
}

/** Chosen by the client, so its frames route before any reply names them. */
export function newMediaFileStreamId(): number {
  return Math.floor(Math.random() * 0xffff_ffff) + 1
}

export function mediaFileStreamIdOf(method: string, params: unknown): number | null {
  return STREAM_METHODS.has(method) &&
    typeof params === 'object' &&
    params !== null &&
    'streamId' in params &&
    typeof params.streamId === 'number'
    ? params.streamId
    : null
}

export function sameMediaFileVersion(
  a: MediaFileStreamVersion,
  b: MediaFileStreamVersion
): boolean {
  return (
    a.size === b.size &&
    a.mtime === b.mtime &&
    (a.ctime === undefined || b.ctime === undefined || a.ctime === b.ctime)
  )
}

export function readMediaFileStreamEvent(value: unknown): MediaFileStreamEvent | null {
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    return null
  }
  if (value.type === 'end') {
    return { type: 'end' }
  }
  if (
    value.type === 'data' &&
    'offset' in value &&
    typeof value.offset === 'number' &&
    'contentBase64' in value &&
    typeof value.contentBase64 === 'string'
  ) {
    return { type: 'data', offset: value.offset, contentBase64: value.contentBase64 }
  }
  if (
    value.type === 'start' &&
    'size' in value &&
    typeof value.size === 'number' &&
    'mtime' in value &&
    typeof value.mtime === 'number'
  ) {
    const ctime = 'ctime' in value && typeof value.ctime === 'number' ? value.ctime : undefined
    return {
      type: 'start',
      size: value.size,
      mtime: value.mtime,
      ...(ctime === undefined ? {} : { ctime })
    }
  }
  return null
}
