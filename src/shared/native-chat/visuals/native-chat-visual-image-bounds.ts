import {
  decodeBase64Prefix,
  RASTER_IMAGE_HEADER_PROBE_BYTES,
  RASTER_IMAGE_HEADER_PROBE_GROWTH
} from '../../file-preview/raster-image-base64-preview'
import {
  readRasterImageDimensions,
  type RasterImageDimensions
} from '../../file-preview/raster-image-dimensions'
import { isRasterImagePreviewDimensions } from '../../file-preview/raster-image-preview-limits'
import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-images'

// Bound ISOBMFF traversal so malformed nested containers cannot spin the host renderer.
const AVIF_MAX_BOXES = 512
const AVIF_INITIAL_PROBE_BYTES = 4096

function readUint32Be(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset]! << 24) >>> 0) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  )
}

function readFourCc(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!
  )
}

function hasAvifBrand(bytes: Uint8Array, start: number, end: number): boolean {
  if (end - start < 16) {
    return false
  }
  const major = readFourCc(bytes, start + 8)
  if (major === 'avif' || major === 'avis') {
    return true
  }
  for (let offset = start + 16; offset + 4 <= end; offset += 4) {
    const brand = readFourCc(bytes, offset)
    if (brand === 'avif' || brand === 'avis') {
      return true
    }
  }
  return false
}

export type AvifScanResult =
  | { status: 'valid'; dimensions: RasterImageDimensions }
  | { status: 'invalid' }
  | { status: 'need-more-bytes' }

type AvifScanState = {
  boxes: number
  foundIspe: boolean
  validDimensions: RasterImageDimensions | null
  reachedTerminalMdat: boolean
  status: 'ok' | 'invalid' | 'need-more-bytes'
  totalDecodedBytes: number
}

type AvifContainer = 'root' | 'meta' | 'iprp' | 'ipco'

function scanAvifContainer(
  bytes: Uint8Array,
  start: number,
  end: number,
  container: AvifContainer,
  state: AvifScanState
): void {
  const topLevel = container === 'root'
  let offset = start
  while (offset < end && state.status === 'ok') {
    if (offset + 8 > end) {
      state.status = topLevel && end < state.totalDecodedBytes ? 'need-more-bytes' : 'invalid'
      return
    }
    state.boxes += 1
    if (state.boxes > AVIF_MAX_BOXES) {
      state.status = 'invalid'
      return
    }
    const size32 = readUint32Be(bytes, offset)
    const type = readFourCc(bytes, offset + 4)
    let headerSize = 8
    let boxSize = size32
    if (size32 === 1) {
      if (offset + 16 > end) {
        state.status = topLevel && end < state.totalDecodedBytes ? 'need-more-bytes' : 'invalid'
        return
      }
      boxSize = readUint32Be(bytes, offset + 8) * 0x1_0000_0000 + readUint32Be(bytes, offset + 12)
      headerSize = 16
    } else if (size32 === 0) {
      if (topLevel && end < state.totalDecodedBytes && type === 'meta') {
        state.status = 'need-more-bytes'
        return
      }
      boxSize = (topLevel ? state.totalDecodedBytes : end) - offset
    }
    if (
      !Number.isSafeInteger(boxSize) ||
      boxSize < headerSize ||
      offset + boxSize > state.totalDecodedBytes
    ) {
      state.status = 'invalid'
      return
    }
    if (offset + boxSize > end) {
      // Skip trailing media payload only when it reaches EOF and we already finished scanning metadata.
      if (
        topLevel &&
        type === 'mdat' &&
        state.foundIspe &&
        offset + boxSize === state.totalDecodedBytes
      ) {
        state.reachedTerminalMdat = true
        return
      }
      state.status = topLevel && end < state.totalDecodedBytes ? 'need-more-bytes' : 'invalid'
      return
    }
    const contentStart = offset + headerSize
    const boxEnd = offset + boxSize
    if (container === 'root' && type === 'meta') {
      if (contentStart + 4 > boxEnd) {
        state.status = 'invalid'
        return
      }
      scanAvifContainer(bytes, contentStart + 4, boxEnd, 'meta', state)
    } else if (container === 'meta' && type === 'iprp') {
      scanAvifContainer(bytes, contentStart, boxEnd, 'iprp', state)
    } else if (container === 'iprp' && type === 'ipco') {
      scanAvifContainer(bytes, contentStart, boxEnd, 'ipco', state)
    } else if (container === 'ipco' && type === 'ispe') {
      if (contentStart + 12 > boxEnd) {
        state.status = 'invalid'
        return
      }
      const dims = {
        width: readUint32Be(bytes, contentStart + 4),
        height: readUint32Be(bytes, contentStart + 8)
      }
      if (!isRasterImagePreviewDimensions(dims)) {
        state.status = 'invalid'
        return
      }
      state.foundIspe = true
      state.validDimensions = dims
    }
    offset = boxEnd
  }
}

/** Fail-closed AVIF ISOBMFF `ispe` scan; rejects budget exhaustion, truncation, missing or oversized extents. */
export function scanAvifDimensions(
  bytes: Uint8Array,
  totalDecodedBytes = bytes.byteLength
): AvifScanResult {
  if (bytes.byteLength < 20) {
    return bytes.byteLength < totalDecodedBytes
      ? { status: 'need-more-bytes' }
      : { status: 'invalid' }
  }
  if (readFourCc(bytes, 4) !== 'ftyp') {
    return { status: 'invalid' }
  }
  const ftypSize = readUint32Be(bytes, 0)
  if (ftypSize < 16 || ftypSize > totalDecodedBytes) {
    return { status: 'invalid' }
  }
  if (ftypSize > bytes.byteLength) {
    return { status: 'need-more-bytes' }
  }
  if (!hasAvifBrand(bytes, 0, ftypSize)) {
    return { status: 'invalid' }
  }
  const state: AvifScanState = {
    boxes: 1,
    foundIspe: false,
    validDimensions: null,
    reachedTerminalMdat: false,
    status: 'ok',
    totalDecodedBytes
  }
  scanAvifContainer(bytes, ftypSize, bytes.byteLength, 'root', state)
  if (state.status !== 'ok') {
    return { status: state.status }
  }
  if (bytes.byteLength < totalDecodedBytes && !state.reachedTerminalMdat) {
    return { status: 'need-more-bytes' }
  }
  if (!state.foundIspe || !state.validDimensions) {
    return { status: 'invalid' }
  }
  return { status: 'valid', dimensions: state.validDimensions }
}

/** Fail-closed pre-decode raster bounds check across PNG, JPEG, GIF, WebP, BMP, and AVIF. */
export function hasValidVisualRasterDimensions(
  cleanedBase64: string,
  mimeType: string,
  totalDecodedBytes: number
): boolean {
  const isAvif = mimeType === 'image/avif'
  let probeBytes = isAvif ? AVIF_INITIAL_PROBE_BYTES : RASTER_IMAGE_HEADER_PROBE_BYTES
  for (;;) {
    const prefix = decodeBase64Prefix(cleanedBase64, probeBytes)
    if (!prefix) {
      return false
    }
    const exhausted =
      prefix.byteLength >= totalDecodedBytes ||
      prefix.byteLength < probeBytes ||
      probeBytes >= NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES
    if (isAvif) {
      const scan = scanAvifDimensions(prefix, totalDecodedBytes)
      if (scan.status === 'valid') {
        return true
      }
      if (scan.status === 'invalid' || exhausted) {
        return false
      }
    } else {
      const dimensions = readRasterImageDimensions(prefix)
      if (dimensions !== null) {
        return isRasterImagePreviewDimensions(dimensions)
      }
      if (exhausted) {
        return false
      }
    }
    probeBytes = Math.min(
      probeBytes * RASTER_IMAGE_HEADER_PROBE_GROWTH,
      NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES
    )
  }
}
