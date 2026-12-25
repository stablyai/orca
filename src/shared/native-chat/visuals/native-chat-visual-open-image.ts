import { validateRasterImageDataUri } from '../../file-preview/image-data-uri'
import { isKnownRasterImageMimeType } from '../../file-preview/raster-image-preview-limits'
import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-images'

export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE = 'orca-visual-open-image'

// Base64 expands 8 MB raw binary to 11,184,812 chars; add headroom for the data URI prefix.
export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_SRC_LENGTH =
  Math.ceil(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES / 3) * 4 + 1024

export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH = 512

const BLOB_CANVAS_MAX_SIDE = 16_384
const BLOB_CANVAS_MAX_PIXELS = 32 * 1024 * 1024

const INTERACTIVE_IMAGE_SELECTOR = 'a,button,label,summary,[role="button"],[role="link"],[onclick]'

// Zero-specificity rules so visual authors can override image cursors cleanly.
export const NATIVE_CHAT_VISUAL_IMAGE_ZOOM_CSS =
  `:where(img){cursor:zoom-in}` +
  `:where(${INTERACTIVE_IMAGE_SELECTOR}) :where(img),` +
  `:where(img[role="button"],img[role="link"],img[onclick]){cursor:inherit}`

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/svg+xml'
])

const DATA_IMAGE_URI = /^data:(image\/[a-z0-9.+-]+)((?:;[a-z0-9.+-]+(?:=[^;,\s]+)?)*),([\s\S]+)$/i
const BASE64_BODY = /^[A-Za-z0-9+/=]+$/

export type NativeChatVisualOpenImageMessage = {
  kind: 'open-image'
  src: string
  alt: string
}

function clampAlt(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  if (trimmed.length <= NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH) {
    return trimmed
  }
  // Slice by code point so surrogate pairs are never split.
  return Array.from(trimmed).slice(0, NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH).join('')
}

function normalizeBase64DataUri(mimeType: string, payload: string): string | null {
  const cleaned = payload.replace(/\s/g, '')
  if (!cleaned || !BASE64_BODY.test(cleaned)) {
    return null
  }
  return `data:${mimeType};base64,${cleaned}`
}

/** Validate an inline `data:image/...` payload from a visual frame; null for any other scheme or format. */
export function validateNativeChatVisualOpenImageSrc(src: unknown): string | null {
  if (
    typeof src !== 'string' ||
    !src ||
    src.length > NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_SRC_LENGTH
  ) {
    return null
  }
  const match = DATA_IMAGE_URI.exec(src)
  if (!match) {
    return null
  }
  const mimeType = match[1].toLowerCase()
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    return null
  }
  const params = match[2].split(';').filter(Boolean)
  const isBase64 = params.some((param) => param.toLowerCase() === 'base64')
  const payload = match[3]
  if (isKnownRasterImageMimeType(mimeType)) {
    if (!isBase64) {
      return null
    }
    const normalized = normalizeBase64DataUri(mimeType, payload)
    return normalized ? validateRasterImageDataUri(normalized) : null
  }
  if (mimeType === 'image/svg+xml') {
    return isBase64
      ? normalizeBase64DataUri(mimeType, payload)
      : payload.trim().length > 0
        ? src
        : null
  }
  return isBase64 ? normalizeBase64DataUri(mimeType, payload) : null
}

/** Validate an `orca-visual-open-image` frame message on `channel`, or null for anything else. */
export function readNativeChatVisualOpenImageMessage(
  data: unknown,
  channel: string
): NativeChatVisualOpenImageMessage | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  if (
    !('channel' in data) ||
    data.channel !== channel ||
    !('type' in data) ||
    data.type !== NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE
  ) {
    return null
  }
  const src = validateNativeChatVisualOpenImageSrc('src' in data ? data.src : undefined)
  if (!src) {
    return null
  }
  return {
    kind: 'open-image',
    src,
    alt: clampAlt('alt' in data ? data.alt : undefined)
  }
}

/** Plain ES5 image click-to-zoom handler embedded inside the visual shell's bootstrap script. */
export function nativeChatVisualOpenImageScript(): string {
  const cfg = JSON.stringify({
    type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
    maxSrc: NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_SRC_LENGTH,
    maxAlt: NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH,
    interactive: INTERACTIVE_IMAGE_SELECTOR
  })
  return `var IMG = ${cfg}
function resolveVisualImageDataUrl(img) {
  var src = (img.currentSrc || img.getAttribute('src') || '').trim()
  if (/^data:image\\//i.test(src)) return src
  if (/^blob:/i.test(src)) {
    var w = img.naturalWidth, h = img.naturalHeight
    if (!img.complete || !(w > 0 && h > 0) || w > ${BLOB_CANVAS_MAX_SIDE} || h > ${BLOB_CANVAS_MAX_SIDE} || w * h > ${BLOB_CANVAS_MAX_PIXELS}) return null
    var canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    try {
      var ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(img, 0, 0)
      return canvas.toDataURL('image/png')
    } catch (_) {
      return null
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  }
  return null
}
// Bubble phase lets visual-authored click handlers call preventDefault() first.
document.addEventListener('click', function (event) {
  if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  var node = event.target
  while (node && node.nodeType !== 1) node = node.parentNode
  if (!node || node.tagName !== 'IMG') return
  if (node.closest && node.closest(IMG.interactive)) return
  var src = resolveVisualImageDataUrl(node)
  if (!src || src.length > IMG.maxSrc) return
  var alt = typeof node.alt === 'string' ? node.alt.trim().slice(0, IMG.maxAlt) : ''
  send({ type: IMG.type, src: src, alt: alt })
}, false)`
}
