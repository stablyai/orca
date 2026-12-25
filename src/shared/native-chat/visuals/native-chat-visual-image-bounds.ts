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
const SVG_PROLOG = /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\][^>]*)?>)*/i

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

type AvifScanState = {
  boxes: number
  found: boolean
  validDimensions: RasterImageDimensions | null
  invalidDimensions: RasterImageDimensions | null
}

function scanAvifContainer(
  bytes: Uint8Array,
  start: number,
  end: number,
  state: AvifScanState
): void {
  let offset = start
  while (offset + 8 <= end && state.boxes < AVIF_MAX_BOXES && !state.invalidDimensions) {
    state.boxes += 1
    const size32 = readUint32Be(bytes, offset)
    const type = readFourCc(bytes, offset + 4)
    let headerSize = 8
    let boxSize = size32
    if (size32 === 1) {
      if (offset + 16 > end) {
        return
      }
      const hi = readUint32Be(bytes, offset + 8)
      const lo = readUint32Be(bytes, offset + 12)
      boxSize = hi * 0x1_0000_0000 + lo
      headerSize = 16
    } else if (size32 === 0) {
      boxSize = end - offset
    }
    if (boxSize < headerSize || offset + boxSize > end) {
      return
    }
    const contentStart = offset + headerSize
    const boxEnd = offset + boxSize
    if (type === 'meta' && contentStart + 4 <= boxEnd) {
      scanAvifContainer(bytes, contentStart + 4, boxEnd, state)
    } else if (type === 'iprp' || type === 'ipco') {
      scanAvifContainer(bytes, contentStart, boxEnd, state)
    } else if (type === 'ispe' && contentStart + 12 <= boxEnd) {
      const width = readUint32Be(bytes, contentStart + 4)
      const height = readUint32Be(bytes, contentStart + 8)
      state.found = true
      const dims = { width, height }
      if (!isRasterImagePreviewDimensions(dims)) {
        state.invalidDimensions = dims
        return
      }
      state.validDimensions = dims
    }
    offset = boxEnd
  }
}

/** Read AVIF ISOBMFF `ispe` box extents; returns an invalid extent immediately if any exceeds limits. */
export function readAvifDimensions(bytes: Uint8Array): RasterImageDimensions | null {
  if (bytes.byteLength < 20 || readFourCc(bytes, 4) !== 'ftyp') {
    return null
  }
  const ftypSize = readUint32Be(bytes, 0)
  if (ftypSize < 16 || ftypSize > bytes.byteLength || !hasAvifBrand(bytes, 0, ftypSize)) {
    return null
  }
  const state: AvifScanState = {
    boxes: 0,
    found: false,
    validDimensions: null,
    invalidDimensions: null
  }
  scanAvifContainer(bytes, ftypSize, bytes.byteLength, state)
  if (!state.found) {
    return null
  }
  return state.invalidDimensions ?? state.validDimensions
}

/** Fail-closed pre-decode raster bounds check across PNG, JPEG, GIF, WebP, BMP, and AVIF. */
export function hasValidVisualRasterDimensions(cleanedBase64: string, mimeType: string): boolean {
  const isAvif = mimeType === 'image/avif'
  let probeBytes = isAvif ? AVIF_INITIAL_PROBE_BYTES : RASTER_IMAGE_HEADER_PROBE_BYTES
  for (;;) {
    const prefix = decodeBase64Prefix(cleanedBase64, probeBytes)
    if (!prefix) {
      return false
    }
    const exhausted =
      prefix.byteLength < probeBytes || probeBytes >= NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES
    const dimensions = isAvif ? readAvifDimensions(prefix) : readRasterImageDimensions(prefix)
    if (dimensions !== null) {
      return isRasterImagePreviewDimensions(dimensions)
    }
    if (exhausted) {
      return false
    }
    probeBytes = Math.min(
      probeBytes * RASTER_IMAGE_HEADER_PROBE_GROWTH,
      NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES
    )
  }
}

/** Confirm an SVG data payload begins with an `<svg` root element within the first 4 KiB. */
export function hasSvgRootElement(svgText: string): boolean {
  const head = svgText.slice(0, 4096)
  const root = SVG_PROLOG.exec(head)?.[0].length ?? 0
  return /^<svg[ \t\r\n/>]/.test(head.slice(root, root + 5))
}
