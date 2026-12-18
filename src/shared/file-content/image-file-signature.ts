export type ImageFileSignature = {
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  extension: 'png' | 'jpg' | 'gif' | 'webp'
}

export const IMAGE_SIGNATURE_BYTES = 12
/** A file name that already ends in an image extension. */
export const IMAGE_FILE_NAME_EXTENSION = /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?)$/i

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]

function startsWith(buffer: Uint8Array, bytes: readonly number[], offset = 0): boolean {
  return (
    buffer.length >= offset + bytes.length &&
    bytes.every((byte, index) => buffer[offset + index] === byte)
  )
}

function startsWithAscii(buffer: Uint8Array, text: string, offset = 0): boolean {
  return startsWith(
    buffer,
    Array.from(text, (char) => char.charCodeAt(0)),
    offset
  )
}

// Signature checks identify file types without proving the image decodes.
/** PNG, JPEG, GIF or WebP: the formats agents take inline. */
export function detectImageFileSignature(buffer: Uint8Array): ImageFileSignature | null {
  if (startsWith(buffer, PNG_SIGNATURE)) {
    return { mimeType: 'image/png', extension: 'png' }
  }
  if (startsWith(buffer, JPEG_SIGNATURE)) {
    return { mimeType: 'image/jpeg', extension: 'jpg' }
  }
  if (startsWithAscii(buffer, 'GIF87a') || startsWithAscii(buffer, 'GIF89a')) {
    return { mimeType: 'image/gif', extension: 'gif' }
  }
  if (startsWithAscii(buffer, 'RIFF') && startsWithAscii(buffer, 'WEBP', 8)) {
    return { mimeType: 'image/webp', extension: 'webp' }
  }
  return null
}

export type ImageFileExtension =
  | ImageFileSignature['extension']
  | 'heic'
  | 'heif'
  | 'avif'
  | 'tiff'
  | 'bmp'

const ISO_MEDIA_IMAGE_EXTENSION_BY_BRAND: Readonly<Record<string, ImageFileExtension>> = {
  heic: 'heic',
  heix: 'heic',
  heim: 'heic',
  heis: 'heic',
  hevc: 'heic',
  hevx: 'heic',
  mif1: 'heif',
  msf1: 'heif',
  avif: 'avif',
  avis: 'avif'
}

// Real `ftyp` boxes list a handful of brands; a forged size must not turn a sniff into a long scan.
const FTYP_SCAN_MAX_BYTES = 4096

/**
 * ImageMagick and libheif write AVIF under the generic HEIF brand `mif1`, listing `avif` among the
 * compatible brands browsers read. A listed HEVC brand means the file may hold HEVC, so it stays HEIF.
 */
function ftypListsOnlyAvifCodec(buffer: Uint8Array): boolean {
  const boxSize = new DataView(buffer.buffer, buffer.byteOffset, 4).getUint32(0)
  const end = Math.min(boxSize, buffer.length, FTYP_SCAN_MAX_BYTES)
  let listsAvif = false
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    const codec =
      ISO_MEDIA_IMAGE_EXTENSION_BY_BRAND[
        String.fromCharCode(...buffer.subarray(offset, offset + 4))
      ]
    if (codec === 'heic') {
      return false
    }
    listsAvif ||= codec === 'avif'
  }
  return listsAvif
}

/** The extension for any image format these bytes are known to be, so a save never names one format as another. */
export function detectImageFileExtension(buffer: Uint8Array): ImageFileExtension | null {
  const inline = detectImageFileSignature(buffer)
  if (inline) {
    return inline.extension
  }
  if (startsWithAscii(buffer, 'ftyp', 4) && buffer.length >= 12) {
    const brand = String.fromCharCode(...buffer.subarray(8, 12))
    const extension = ISO_MEDIA_IMAGE_EXTENSION_BY_BRAND[brand] ?? null
    return extension === 'heif' && ftypListsOnlyAvifCodec(buffer) ? 'avif' : extension
  }
  if (
    startsWith(buffer, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(buffer, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return 'tiff'
  }
  // BMP's reserved header bytes are zero; "BM" alone also starts ordinary text.
  if (startsWithAscii(buffer, 'BM') && startsWith(buffer, [0, 0, 0, 0], 6)) {
    return 'bmp'
  }
  return null
}

// Whitespace, XML declarations, comments and a doctype (whose internal subset may hold `>`) before the root.
const SVG_PROLOG = /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\][^>]*)?>)*/i

/** The type a browser draws these bytes as, by their content alone: raster formats Chromium and WebKit decode, or SVG by its root element. */
export function detectBrowserImageMimeType(buffer: Uint8Array): string | null {
  const extension = detectImageFileExtension(buffer)
  if (extension) {
    return extension === 'avif' || extension === 'bmp'
      ? `image/${extension}`
      : (detectImageFileSignature(buffer)?.mimeType ?? null)
  }
  return startsWithSvgRoot(buffer) ? 'image/svg+xml' : null
}

/** Whether an `<svg>` root follows the prolog within the first `headBytes` bytes. */
export function startsWithSvgRoot(buffer: Uint8Array, headBytes = 4096): boolean {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(buffer.subarray(0, headBytes))
  const root = SVG_PROLOG.exec(head)?.[0].length ?? 0
  // XML names are case-sensitive.
  return /^<svg[ \t\r\n/>]/.test(head.slice(root, root + 5))
}
