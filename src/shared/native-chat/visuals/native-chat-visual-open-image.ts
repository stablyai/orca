import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-images'

/** A click on an image inside a visual asks the host to show it larger; the host owns the viewer. */
export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE = 'orca-visual-open-image'

// The largest image a visual may carry, as base64 behind a data:image/…;base64, prefix.
const MAX_IMAGE_DATA_URL_LENGTH = Math.ceil(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES / 3) * 4 + 64
const MAX_IMAGE_ALT_LENGTH = 200
// An image inside one of these already has a click of its own.
const OWN_CLICK_TARGETS = 'a,button,label,summary,[onclick],[role=button],[role=link]'

// :where keeps both rules as easy to override as any other shell default.
export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_CSS = `img{cursor:zoom-in}:where(${OWN_CLICK_TARGETS}) img{cursor:inherit}`

/** Runs inside the shell's bootstrap closure, which provides `send`. */
export const NATIVE_CHAT_VISUAL_OPEN_IMAGE_SCRIPT = `var clickedImage = null
// Capture first, because a page handler may swap the image's source during the click.
window.addEventListener('click', function (event) {
  if (!event.isTrusted) return
  clickedImage = null
  var image = event.target
  if (event.button !== 0 || !image || image.tagName !== 'IMG' || image.closest(${JSON.stringify(OWN_CLICK_TARGETS)})) return
  var src = image.currentSrc || image.src || '', canvas = null
  // The host cannot load this opaque origin's blob: URLs, so redraw them; external images stay put, even CORS-approved ones.
  if (src.slice(0, 5) === 'blob:') {
    try {
      canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d').drawImage(image, 0, 0)
    } catch (_) { return }
  } else if (src.slice(0, 11) !== 'data:image/') return
  clickedImage = { event: event, src: src, canvas: canvas, alt: image.alt || '' }
}, true)
document.addEventListener('click', function (event) {
  var clicked = clickedImage
  if (!clicked || clicked.event !== event) return
  clickedImage = null
  // Wait for every page handler, so one that takes the click for itself can cancel this.
  setTimeout(function () {
    if (event.defaultPrevented) return
    var src = clicked.src
    if (clicked.canvas) {
      try { src = clicked.canvas.toDataURL('image/png') } catch (_) { return }
    }
    send({ type: ${JSON.stringify(NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE)}, src: src, alt: clicked.alt })
  }, 0)
})`

/** The image a visual's shell asked to open on `channel`, or null for anything else.
 *  Only inline image data passes, so a visual cannot point the host at a file or URL of its choosing. */
export function readNativeChatVisualOpenImage(
  data: unknown,
  channel: string
): { src: string; alt: string } | null {
  if (typeof data !== 'object' || data === null || !('channel' in data) || !('type' in data)) {
    return null
  }
  if (data.channel !== channel || data.type !== NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE) {
    return null
  }
  const src = 'src' in data ? data.src : undefined
  if (
    typeof src !== 'string' ||
    !src.startsWith('data:image/') ||
    src.length > MAX_IMAGE_DATA_URL_LENGTH
  ) {
    return null
  }
  const alt = 'alt' in data && typeof data.alt === 'string' ? data.alt : ''
  return { src, alt: alt.slice(0, MAX_IMAGE_ALT_LENGTH) }
}
