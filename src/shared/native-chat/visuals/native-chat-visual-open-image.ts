import { decodeBase64Prefix } from '../../file-preview/raster-image-base64-preview'
import { hasValidVisualRasterDimensions } from './native-chat-visual-image-bounds'
import { hasValidSvgRoot } from './native-chat-visual-svg-bounds'
import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-images'

export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE = 'orca-visual-open-image'

// Base64 expands 8 MiB raw binary to 11,184,812 chars; add headroom for the data URI prefix.
export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_SRC_LENGTH =
  Math.ceil(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES / 3) * 4 + 1024

// Cap inline SVG payloads tighter than 8 MiB raster bitmaps to bound XML/filter rendering cost.
export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_SVG_MAX_BYTES = 1024 * 1024

// Safe ceiling for frame-generated blob: re-encodes so decoded bytes stay strictly <= 8 MiB.
const BLOB_REENCODE_MAX_SRC_LENGTH = Math.floor(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES / 3) * 4

export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH = 512
const MAX_ALT_LEADING_WHITESPACE = 1024

const BLOB_CANVAS_MAX_SIDE = 16_384
const BLOB_CANVAS_MAX_PIXELS = 32 * 1024 * 1024

const INTERACTIVE_IMAGE_SELECTOR = 'a,button,label,summary,[role="button"],[role="link"],[onclick]'
const ZOOMABLE_IMAGE_SELECTOR = 'img[src^="data:image/" i],img[src^="blob:" i]'

// Zero-specificity rules advertise zoom only for supported inline/blob sources while letting authors override.
export const NATIVE_CHAT_VISUAL_IMAGE_ZOOM_CSS =
  `:where(${ZOOMABLE_IMAGE_SELECTOR}){cursor:zoom-in}` +
  `:where(${INTERACTIVE_IMAGE_SELECTOR}) :where(${ZOOMABLE_IMAGE_SELECTOR}),` +
  `:where(img[role="button"],img[role="link"],img[onclick]){cursor:inherit}`

const RASTER_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp'
])

const DATA_IMAGE_URI = /^data:(image\/[a-z0-9.+-]+)((?:;[a-z0-9.+-]+(?:=[^;,\s]+)?)*),([\s\S]+)$/i
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/
const PERCENT_ESCAPE_RUN = /(?:%[0-9a-fA-F]{2})+/g

export type NativeChatVisualOpenImageMessage = {
  kind: 'open-image'
  src: string
  alt: string
}

/** O(MAX_ALT) code-point-safe truncation without allocating on unbounded untrusted strings. */
function clampAlt(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  let start = 0
  const maxStart = Math.min(value.length, MAX_ALT_LEADING_WHITESPACE)
  while (start < maxStart && /\s/.test(value.charAt(start))) {
    start += 1
  }
  let end = start
  let codePoints = 0
  while (end < value.length && codePoints < NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH) {
    const cp = value.codePointAt(end)!
    end += cp > 0xffff ? 2 : 1
    codePoints += 1
  }
  return value.slice(start, end).trim()
}

function decodedBase64Bytes(cleaned: string): number {
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0
  return Math.floor((cleaned.length * 3) / 4) - padding
}

function parseValidatedBase64(
  payload: string,
  maxBytes: number
): { cleaned: string; decodedBytes: number } | null {
  const cleaned = payload.replace(/\s/g, '')
  if (!cleaned || cleaned.length % 4 === 1 || !BASE64_BODY.test(cleaned)) {
    return null
  }
  const decodedBytes = decodedBase64Bytes(cleaned)
  if (decodedBytes <= 0 || decodedBytes > maxBytes) {
    return null
  }
  return { cleaned, decodedBytes }
}

/** Decode valid `%XX` UTF-8 escapes while leaving literal `%` characters (like `width="100%"`) intact. */
function decodePercentForgiving(payload: string): string {
  return payload.replace(PERCENT_ESCAPE_RUN, (run) => {
    try {
      return decodeURIComponent(run)
    } catch {
      const bytes = new Uint8Array(run.length / 3)
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = Number.parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16)
      }
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    }
  })
}

function validateSvgDataUri(src: string, payload: string, isBase64: boolean): string | null {
  if (isBase64) {
    const parsed = parseValidatedBase64(payload, NATIVE_CHAT_VISUAL_OPEN_IMAGE_SVG_MAX_BYTES)
    if (!parsed) {
      return null
    }
    const prefix = decodeBase64Prefix(parsed.cleaned, 4096)
    if (!prefix) {
      return null
    }
    const head = new TextDecoder('utf-8', { fatal: false }).decode(prefix)
    return hasValidSvgRoot(head) ? `data:image/svg+xml;base64,${parsed.cleaned}` : null
  }
  if (!payload.trim() || payload.length > NATIVE_CHAT_VISUAL_OPEN_IMAGE_SVG_MAX_BYTES * 3) {
    return null
  }
  const decoded = decodePercentForgiving(payload)
  const decodedBytes = new TextEncoder().encode(decoded).byteLength
  if (decodedBytes <= 0 || decodedBytes > NATIVE_CHAT_VISUAL_OPEN_IMAGE_SVG_MAX_BYTES) {
    return null
  }
  return hasValidSvgRoot(decoded) ? src : null
}

/** O(1) envelope check so the host can gate focus, activation, and cooldown before touching `src`. */
export function isNativeChatVisualOpenImageEnvelope(
  data: unknown,
  channel: string
): data is Record<string, unknown> {
  return (
    typeof data === 'object' &&
    data !== null &&
    'channel' in data &&
    data.channel === channel &&
    'type' in data &&
    data.type === NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE
  )
}

/** Validate an inline `data:image/...` payload from a visual frame; null for any other scheme, format, or unsafe bounds. */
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
  const params = match[2].split(';').filter(Boolean)
  const isBase64 = params.some((param) => param.toLowerCase() === 'base64')
  const payload = match[3]
  if (mimeType === 'image/svg+xml') {
    return validateSvgDataUri(src, payload, isBase64)
  }
  if (!RASTER_IMAGE_MIME_TYPES.has(mimeType) || !isBase64) {
    return null
  }
  const parsed = parseValidatedBase64(payload, NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES)
  if (!parsed || !hasValidVisualRasterDimensions(parsed.cleaned, mimeType, parsed.decodedBytes)) {
    return null
  }
  return `data:${mimeType};base64,${parsed.cleaned}`
}

/** Validate an `orca-visual-open-image` frame message on `channel`, or null for anything else. */
export function readNativeChatVisualOpenImageMessage(
  data: unknown,
  channel: string
): NativeChatVisualOpenImageMessage | null {
  if (!isNativeChatVisualOpenImageEnvelope(data, channel)) {
    return null
  }
  const src = validateNativeChatVisualOpenImageSrc(data.src)
  if (!src) {
    return null
  }
  return {
    kind: 'open-image',
    src,
    alt: clampAlt(data.alt)
  }
}

/** Plain ES5 image click-to-zoom handler embedded inside the visual shell's bootstrap script. */
export function nativeChatVisualOpenImageScript(): string {
  const cfg = JSON.stringify({
    type: NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE,
    maxSrc: NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_SRC_LENGTH,
    maxBlobSrc: BLOB_REENCODE_MAX_SRC_LENGTH,
    maxAlt: NATIVE_CHAT_VISUAL_OPEN_IMAGE_MAX_ALT_LENGTH,
    interactive: INTERACTIVE_IMAGE_SELECTOR
  })
  return `var IMG = ${cfg}
function truncateCodePoints(text, max) {
  var out = '', count = 0
  for (var i = 0; i < text.length && count < max; i += 1) {
    var code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      var next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text.slice(i, i + 2)
        i += 1
        count += 1
        continue
      }
    }
    out += text.charAt(i)
    count += 1
  }
  return out
}
function encodeCanvasWithinLimit(canvas, img, w, h, maxLen) {
  var scales = [1, 0.75, 0.5, 0.35]
  for (var s = 0; s < scales.length; s += 1) {
    var sw = Math.max(1, Math.round(w * scales[s])), sh = Math.max(1, Math.round(h * scales[s]))
    canvas.width = sw
    canvas.height = sh
    var ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, sw, sh)
    var attempts = s === 0
      ? [['image/png'], ['image/webp', 0.92], ['image/jpeg', 0.92]]
      : [['image/webp', 0.85], ['image/jpeg', 0.85]]
    for (var a = 0; a < attempts.length; a += 1) {
      var out = attempts[a].length > 1 ? canvas.toDataURL(attempts[a][0], attempts[a][1]) : canvas.toDataURL(attempts[a][0])
      if (out && out.length <= maxLen && out.indexOf('data:' + attempts[a][0]) === 0) return out
    }
  }
  return null
}
function resolveVisualImageDataUrl(img) {
  var src = (img.currentSrc || img.getAttribute('src') || '').trim()
  if (/^data:image\\//i.test(src)) return src
  if (/^blob:/i.test(src)) {
    var w = img.naturalWidth, h = img.naturalHeight
    if (!img.complete || !(w > 0 && h > 0) || w > ${BLOB_CANVAS_MAX_SIDE} || h > ${BLOB_CANVAS_MAX_SIDE} || w * h > ${BLOB_CANVAS_MAX_PIXELS}) return null
    var canvas = document.createElement('canvas')
    try {
      return encodeCanvasWithinLimit(canvas, img, w, h, IMG.maxBlobSrc)
    } catch (_) {
      return null
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  }
  return null
}
// Defer past click propagation (like the wheel handler) so later document/window listeners can call preventDefault().
document.addEventListener('click', function (event) {
  if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  var node = event.target
  while (node && node.nodeType !== 1) node = node.parentNode
  if (!node || node.tagName !== 'IMG') return
  if (node.closest && node.closest(IMG.interactive)) return
  var initialSrc = (node.currentSrc || node.getAttribute('src') || '').trim()
  if (!/^(?:data:image\\/|blob:)/i.test(initialSrc)) return
  setTimeout(function () {
    if (event.defaultPrevented || !node.isConnected) return
    var currentSrc = (node.currentSrc || node.getAttribute('src') || '').trim()
    if (currentSrc !== initialSrc) return
    var src = resolveVisualImageDataUrl(node)
    if (!src || src.length > IMG.maxSrc) return
    var alt = typeof node.alt === 'string' ? truncateCodePoints(node.alt.trim(), IMG.maxAlt) : ''
    send({ type: IMG.type, src: src, alt: alt })
  }, 0)
}, false)`
}
