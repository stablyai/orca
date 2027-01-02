import { MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES } from './manifest-contract'

// Clear of compressed (0x7a), terminal (0x74), channel (0x6d), lane (0x6c), download copy (0x64), and screencast (0x62).
const MOBILE_WEB_BUNDLE_PACK_FRAME_KIND = 0x70
const PACK_FRAME_VERSION = 1
const MOBILE_WEB_BUNDLE_PACK_FRAME_HEADER_BYTES = 10

export enum MobileWebBundlePackEncoding {
  Identity = 0,
  Brotli = 1,
  Gzip = 2
}

export type MobileWebBundlePackFrame = {
  readonly streamId: number
  readonly seq: number
  readonly payload: Uint8Array
}

export type MobileWebBundlePackRecord = {
  readonly path: string
  readonly encoding: MobileWebBundlePackEncoding
  readonly rawByteLength: number
  readonly wireBytes: Uint8Array<ArrayBuffer>
}

/** A record the stream ended inside: `wireBytes` is full length, with its first `written` bytes received. */
export type MobileWebBundlePackCutRecord = MobileWebBundlePackRecord & { readonly written: number }

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8', { fatal: true })
const MAX_PATH_BYTES = 255
// encoding(1) + pathLength(2) + path(1..255) + rawByteLength(4) + wireByteLength(4)
const RECORD_PREFIX_BYTES = 3
const RECORD_SIZES_BYTES = 8
const MAX_RECORD_HEADER_BYTES = RECORD_PREFIX_BYTES + MAX_PATH_BYTES + RECORD_SIZES_BYTES

function isMobileWebBundlePackStreamId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 0xffffffff
}

export function readPackStreamIdParam(params: unknown): number | null {
  if (!params || typeof params !== 'object' || !('streamId' in params)) {
    return null
  }
  return isMobileWebBundlePackStreamId(params.streamId) ? params.streamId : null
}

export function isMobileWebBundlePackFrameKind(bytes: Uint8Array<ArrayBufferLike>): boolean {
  return bytes.byteLength > 0 && bytes[0] === MOBILE_WEB_BUNDLE_PACK_FRAME_KIND
}

export function encodeMobileWebBundlePackFrame(frame: MobileWebBundlePackFrame): Uint8Array {
  const out = new Uint8Array(MOBILE_WEB_BUNDLE_PACK_FRAME_HEADER_BYTES + frame.payload.byteLength)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint8(0, MOBILE_WEB_BUNDLE_PACK_FRAME_KIND)
  view.setUint8(1, PACK_FRAME_VERSION)
  view.setUint32(2, frame.streamId, true)
  view.setUint32(6, frame.seq, true)
  out.set(frame.payload, MOBILE_WEB_BUNDLE_PACK_FRAME_HEADER_BYTES)
  return out
}

/** Null when not a well-formed pack stream frame. Payload is a zero-copy view. */
export function decodeMobileWebBundlePackFrame(
  bytes: Uint8Array<ArrayBufferLike>
): MobileWebBundlePackFrame | null {
  if (
    bytes.byteLength < MOBILE_WEB_BUNDLE_PACK_FRAME_HEADER_BYTES ||
    !isMobileWebBundlePackFrameKind(bytes) ||
    bytes[1] !== PACK_FRAME_VERSION
  ) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const streamId = view.getUint32(2, true)
  const seq = view.getUint32(6, true)
  if (!isMobileWebBundlePackStreamId(streamId)) {
    return null
  }
  const payload = new Uint8Array(
    bytes.buffer,
    bytes.byteOffset + MOBILE_WEB_BUNDLE_PACK_FRAME_HEADER_BYTES,
    bytes.byteLength - MOBILE_WEB_BUNDLE_PACK_FRAME_HEADER_BYTES
  )
  return { streamId, seq, payload }
}

export function encodeMobileWebBundlePackRecordHeader(args: {
  path: string
  encoding: MobileWebBundlePackEncoding
  rawByteLength: number
  wireByteLength: number
}): Uint8Array {
  const pathBytes = ENCODER.encode(args.path)
  if (pathBytes.byteLength === 0 || pathBytes.byteLength > MAX_PATH_BYTES) {
    throw new RangeError(`pack record path length out of range: ${pathBytes.byteLength}`)
  }
  const header = new Uint8Array(RECORD_PREFIX_BYTES + pathBytes.byteLength + RECORD_SIZES_BYTES)
  const view = new DataView(header.buffer)
  view.setUint8(0, args.encoding)
  view.setUint16(1, pathBytes.byteLength, true)
  header.set(pathBytes, RECORD_PREFIX_BYTES)
  const sizesOffset = RECORD_PREFIX_BYTES + pathBytes.byteLength
  view.setUint32(sizesOffset, args.rawByteLength, true)
  view.setUint32(sizesOffset + 4, args.wireByteLength, true)
  return header
}

function isValidPackEncoding(value: number): value is MobileWebBundlePackEncoding {
  return (
    value === MobileWebBundlePackEncoding.Identity ||
    value === MobileWebBundlePackEncoding.Brotli ||
    value === MobileWebBundlePackEncoding.Gzip
  )
}

type ActiveRecord = {
  readonly path: string
  readonly encoding: MobileWebBundlePackEncoding
  readonly rawByteLength: number
  readonly wireBytes: Uint8Array<ArrayBuffer>
  written: number
}

/**
 * Incremental parser for packed Web Shell records spanning arbitrary binary frame boundaries.
 * Emits each record as soon as its final wire byte lands so clients can decompress, hash, and
 * persist assets while the rest of the stream is still in flight.
 */
export class MobileWebBundlePackRecordReader {
  private readonly headerBuf = new Uint8Array(MAX_RECORD_HEADER_BYTES)
  private headerLen = 0
  private active: ActiveRecord | null = null

  constructor(private readonly maxWireBytes = MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES) {}

  push(chunk: Uint8Array, onRecord: (record: MobileWebBundlePackRecord) => void): void {
    let offset = 0
    while (offset < chunk.byteLength) {
      if (this.active !== null) {
        const remaining = this.active.wireBytes.byteLength - this.active.written
        const take = Math.min(remaining, chunk.byteLength - offset)
        this.active.wireBytes.set(chunk.subarray(offset, offset + take), this.active.written)
        this.active.written += take
        offset += take
        if (this.active.written === this.active.wireBytes.byteLength) {
          const completed = this.active
          this.active = null
          onRecord({
            path: completed.path,
            encoding: completed.encoding,
            rawByteLength: completed.rawByteLength,
            wireBytes: completed.wireBytes
          })
        }
        continue
      }

      // Accumulate header prefix until pathLength is known, then until full record header lands.
      const needed = this.neededHeaderBytes()
      const take = Math.min(needed - this.headerLen, chunk.byteLength - offset)
      this.headerBuf.set(chunk.subarray(offset, offset + take), this.headerLen)
      this.headerLen += take
      offset += take

      if (this.headerLen < RECORD_PREFIX_BYTES) {
        continue
      }
      const totalHeader = this.neededHeaderBytes()
      if (this.headerLen < totalHeader) {
        continue
      }
      const record = this.parseHeader(totalHeader)
      this.headerLen = 0
      if (record.wireBytes.byteLength === 0) {
        onRecord({
          path: record.path,
          encoding: record.encoding,
          rawByteLength: record.rawByteLength,
          wireBytes: record.wireBytes
        })
      } else {
        this.active = record
      }
    }
  }

  /** Throws if any partial record header or body remained unclosed at stream end. */
  finish(): void {
    if (this.headerLen > 0 || this.active !== null) {
      throw new Error('mobile web bundle pack stream ended mid-record')
    }
  }

  cutRecord(): MobileWebBundlePackCutRecord | null {
    return this.active
  }

  private neededHeaderBytes(): number {
    if (this.headerLen < RECORD_PREFIX_BYTES) {
      return RECORD_PREFIX_BYTES
    }
    const view = new DataView(this.headerBuf.buffer)
    const pathLen = view.getUint16(1, true)
    if (pathLen === 0 || pathLen > MAX_PATH_BYTES) {
      throw new Error(`mobile web bundle pack record has invalid path length ${pathLen}`)
    }
    return RECORD_PREFIX_BYTES + pathLen + RECORD_SIZES_BYTES
  }

  private parseHeader(totalHeader: number): ActiveRecord {
    const view = new DataView(this.headerBuf.buffer)
    const encoding = view.getUint8(0)
    if (!isValidPackEncoding(encoding)) {
      throw new Error(`mobile web bundle pack record has unknown encoding ${encoding}`)
    }
    const pathLen = view.getUint16(1, true)
    const path = DECODER.decode(
      this.headerBuf.subarray(RECORD_PREFIX_BYTES, RECORD_PREFIX_BYTES + pathLen)
    )
    const sizesOffset = RECORD_PREFIX_BYTES + pathLen
    const rawByteLength = view.getUint32(sizesOffset, true)
    const wireByteLength = view.getUint32(sizesOffset + 4, true)
    if (
      sizesOffset + RECORD_SIZES_BYTES !== totalHeader ||
      rawByteLength > MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES ||
      wireByteLength > this.maxWireBytes
    ) {
      throw new Error(
        `mobile web bundle pack record ${path} exceeds byte limit (${rawByteLength}/${wireByteLength})`
      )
    }
    return {
      path,
      encoding,
      rawByteLength,
      wireBytes: new Uint8Array(new ArrayBuffer(wireByteLength)),
      written: 0
    }
  }
}
