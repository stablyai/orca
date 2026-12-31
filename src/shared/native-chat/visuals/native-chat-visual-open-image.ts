// A tap on a picture inside a visual asks the host to show it larger; the host owns the viewer.

import { validateRasterImageDataUri } from '../../file-preview/image-data-uri'
import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-image-source'
import { isNativeChatVisualImagePlaceholder } from './native-chat-visual-images'

const NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE = 'orca-visual-open-image'

// Base64 of the largest picture, plus its `data:` prefix.
const MAX_IMAGE_LENGTH = Math.ceil(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES / 3) * 4 + 64
const MAX_IMAGE_ALT_LENGTH = 200

// iOS sends a tap on a plain element only when it looks clickable; :where lets the visual's own CSS win.
const OPEN_IMAGE_CSS =
  ':where(img:is([src^="data:image/" i],[src^="blob:" i],[srcset^="data:image/" i])){cursor:pointer;-webkit-tap-highlight-color:rgba(0,0,0,0)}:where(a,button,label,summary,[role=button],[role=link]) :where(img){-webkit-tap-highlight-color:inherit}'

/**
 * Runs before the visual's own scripts and alone holds `key`, so a message carrying it proves a real tap.
 * The visual can replace any built-in, setters on Object.prototype included: `key` goes only into the
 * literal handed to the page's own postMessage, never into a kept object or another call.
 * It posts past the phone shell's frame document, which passes nothing up, to the page that embeds it.
 * A picture whose tap the visual uses itself is left to the visual.
 */
function openImageScript(key: string): string {
  return `(function () {
'use strict'
var key = ${JSON.stringify(key)}, LONG_PRESS_MS = 400
// The visual can read the document, so take the key out of it.
if (document.currentScript) document.currentScript.textContent = ''
var page = window.parent.parent
// Kept from before the visual can replace it: holding the callback would let it send one tap again and again.
var later = window.setTimeout
var style = document.createElement('style')
style.textContent = ${JSON.stringify(OPEN_IMAGE_CSS)}
document.head.appendChild(style)
var TAPS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']
var listening = new WeakSet()
var addListener = EventTarget.prototype.addEventListener
EventTarget.prototype.addEventListener = function (type) {
  if (this && this.nodeType === 1 && TAPS.indexOf(String(type)) !== -1) listening.add(this)
  return addListener.apply(this, arguments)
}
// Body and document listeners often serve the whole visual, so they only count when they act on the tap.
function hasOwnTap(node) {
  for (; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    if (listening.has(node) || node.matches('a,button,label,summary,[role=button],[role=link]')) return true
    for (var i = 0; i < TAPS.length; i++) if (node['on' + TAPS[i]]) return true
  }
  return false
}
function describe(image) {
  // The attribute, unless srcset chose another source: a parsed URL drops a newline that markup may hold.
  var src = image.currentSrc && image.currentSrc !== image.src ? image.currentSrc : image.getAttribute('src') || ''
  return { src: src.trim(), alt: image.alt || '' }
}
var tapped = null, picture = null, changes = null, changed = false, pressedAt = null
window.addEventListener('pointerdown', function (event) { pressedAt = event.timeStamp }, { capture: true, passive: true })
window.addEventListener('pointercancel', function () { pressedAt = null }, { capture: true, passive: true })
window.addEventListener('click', function (event) {
  if (!event.isTrusted) return
  tapped = null
  var held = pressedAt === null ? 0 : event.timeStamp - pressedAt, image = event.target
  pressedAt = null
  if (held >= LONG_PRESS_MS || event.button !== 0 || !image || image.tagName !== 'IMG' || hasOwnTap(image)) return
  // Read it now, because the visual may swap the source as it handles the tap.
  picture = describe(image)
  if (/^blob:/i.test(picture.src)) {
    // The page cannot load this opaque origin's blob: URLs, so redraw them.
    try {
      var canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d').drawImage(image, 0, 0)
      picture.src = canvas.toDataURL('image/png')
    } catch (_) { return }
  }
  if (!/^data:image\\//i.test(picture.src)) return
  tapped = event
  if (changes) changes.disconnect()
  changes = new MutationObserver(function () { changed = true })
  changed = false
  changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
}, true)
window.addEventListener('click', function (event) {
  if (tapped !== event) return
  tapped = null
  var src = picture.src, alt = picture.alt
  // After every handler of the visual: one that cancelled the tap or changed the page has used it.
  later(function () {
    if (!changes) return
    var used = event.defaultPrevented || changed || changes.takeRecords().length > 0
    changes.disconnect()
    changes = null
    if (!used) page.postMessage({ type: ${JSON.stringify(NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE)}, channel: key, src: src, alt: alt }, '*')
  }, 0)
})
})()`
}

/** The shell script's addition for a host that opens pictures; empty for one that does not. */
export function nativeChatVisualOpenImageScript(key: string | undefined): string {
  return key === undefined ? '' : `\n;${openImageScript(key)}`
}

export type NativeChatVisualOpenImage = { src: string; alt: string }

/**
 * The tapped picture, or null for anything else. Only inline image data passes, so a visual cannot point
 * the host at a file or address of its choosing.
 */
export function readNativeChatVisualOpenImage(
  data: unknown,
  key: string
): NativeChatVisualOpenImage | null {
  if (typeof data !== 'object' || data === null || !('channel' in data) || !('type' in data)) {
    return null
  }
  if (
    data.channel !== key ||
    data.type !== NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE ||
    !('src' in data) ||
    typeof data.src !== 'string' ||
    data.src.length > MAX_IMAGE_LENGTH ||
    !/^data:image\//i.test(data.src) ||
    isNativeChatVisualImagePlaceholder(data.src)
  ) {
    return null
  }
  const src = validateRasterImageDataUri(data.src)
  const alt = 'alt' in data && typeof data.alt === 'string' ? data.alt : ''
  return src === null ? null : { src, alt: alt.trim().slice(0, MAX_IMAGE_ALT_LENGTH) }
}
