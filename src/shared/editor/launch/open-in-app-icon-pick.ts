import { OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES } from './open-in-applications'
import { readRasterImageDimensions } from '../../file-preview/raster-image-dimensions'
import { isRasterImagePreviewDimensions } from '../../file-preview/raster-image-preview-limits'

// One English table for custom Open in app icon refusals: main builds the wire error, renderer translates by code.
export const OPEN_IN_APP_ICON_PICK_FAILURE_COPY = {
  unsupportedFormat: 'App icons must be PNG, JPEG, WebP, or ICO files.',
  tooLarge: 'App icon image must be 2MB or smaller.',
  undecodable: 'Could not read that image file.'
} as const

export type OpenInAppIconPickFailureCode = keyof typeof OPEN_IN_APP_ICON_PICK_FAILURE_COPY

export type OpenInAppIconPickFailure = { ok: false; error: string; errorCode?: string }

export type OpenInAppIconPendingImage = {
  bytes: Uint8Array
  mimeType: 'image/webp'
}

export type OpenInAppIconPickResult =
  | { dataUrl: string; fileName: string }
  | { pendingImage: OpenInAppIconPendingImage; fileName: string }
  | OpenInAppIconPickFailure
  | null

export const OPEN_IN_APP_ICON_FILE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'ico'] as const

export type OpenInAppIconFileExtension = (typeof OPEN_IN_APP_ICON_FILE_EXTENSIONS)[number]

export const OPEN_IN_APP_ICON_MIME_BY_EXTENSION: Record<OpenInAppIconFileExtension, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/x-icon'
}

function hasBytesAt(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset < 0 || offset + expected.length > bytes.byteLength) {
    return false
  }
  return expected.every((byte, index) => bytes[offset + index] === byte)
}

function hasAsciiAt(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (offset < 0 || offset + expected.length > bytes.byteLength) {
    return false
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[offset + index] !== expected.charCodeAt(index)) {
      return false
    }
  }
  return true
}

const isPngBytes = (bytes: Uint8Array): boolean =>
  hasBytesAt(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const isJpegBytes = (bytes: Uint8Array): boolean => hasBytesAt(bytes, 0, [0xff, 0xd8])

const isWebpBytes = (bytes: Uint8Array): boolean =>
  hasAsciiAt(bytes, 0, 'RIFF') && hasAsciiAt(bytes, 8, 'WEBP')

const isIcoBytes = (bytes: Uint8Array): boolean => hasBytesAt(bytes, 0, [0x00, 0x00, 0x01, 0x00])

const MAGIC_BYTE_VALIDATORS: Record<OpenInAppIconFileExtension, (bytes: Uint8Array) => boolean> = {
  png: isPngBytes,
  jpg: isJpegBytes,
  jpeg: isJpegBytes,
  webp: isWebpBytes,
  ico: isIcoBytes
}

const EXTENSION_BY_MIME_TYPE: Record<string, OpenInAppIconFileExtension> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico'
}

export function normalizeOpenInAppIconExtension(
  extension: string
): OpenInAppIconFileExtension | null {
  const normalized = extension.trim().replace(/^\./, '').toLowerCase()
  switch (normalized) {
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
    case 'ico':
      return normalized
    default:
      return null
  }
}

export function openInAppIconPickFailure(
  errorCode: OpenInAppIconPickFailureCode
): OpenInAppIconPickFailure {
  return { ok: false, error: OPEN_IN_APP_ICON_PICK_FAILURE_COPY[errorCode], errorCode }
}

/** Validates upload size, extension magic bytes, and header dimensions prior to decoder invocation. */
export function validateOpenInAppIconHeader(
  bytes: Uint8Array,
  extension: string
): OpenInAppIconPickFailure | null {
  if (bytes.byteLength > OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES) {
    return openInAppIconPickFailure('tooLarge')
  }

  const normalizedExtension = normalizeOpenInAppIconExtension(extension)
  if (!normalizedExtension || !MAGIC_BYTE_VALIDATORS[normalizedExtension](bytes)) {
    return openInAppIconPickFailure('unsupportedFormat')
  }

  const dimensions = readRasterImageDimensions(bytes)
  if (!dimensions || !isRasterImagePreviewDimensions(dimensions)) {
    return openInAppIconPickFailure('undecodable')
  }

  return null
}

export function hasValidOpenInAppIconHeaderForMime(bytes: Uint8Array, mimeType: string): boolean {
  const normalizedMime = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const extension = Object.hasOwn(EXTENSION_BY_MIME_TYPE, normalizedMime)
    ? EXTENSION_BY_MIME_TYPE[normalizedMime]
    : undefined
  return extension !== undefined && validateOpenInAppIconHeader(bytes, extension) === null
}
