// A tap on a picture inside a visual asks the host to show it larger; the host owns the viewer.

import { validateRasterImageDataUri } from '../../file-preview/image-data-uri'
import { NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES } from './native-chat-visual-image-source'

const NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE = 'orca-visual-open-image'

// Base64 of the largest picture, plus its `data:` prefix.
const MAX_IMAGE_LENGTH = Math.ceil(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES / 3) * 4 + 64
const MAX_IMAGE_ALT_LENGTH = 200

// iOS sends a tap on a plain element only when it looks clickable; :where lets the visual's own CSS win.
const OPEN_IMAGE_CSS =
  ':where(img:is([src^="data:image/" i],[srcset^="data:image/" i])){cursor:pointer;-webkit-tap-highlight-color:rgba(0,0,0,0)}:where(a,button,label,summary,[role=button],[role=link]) :where(img){-webkit-tap-highlight-color:inherit}'

/**
 * Runs before the visual's own scripts and alone holds `key`, so a message carrying it proves a real tap.
 * The visual can replace any built-in, setters on Object.prototype included: `key` goes only into the
 * literal handed to the page's own postMessage, never into a kept object or another call.
 * It posts past the phone shell's frame document, which passes nothing up, to the page that embeds it.
 * A picture whose tap the visual uses itself is left to the visual.
 */
export function nativeChatVisualOpenImageScript(key: string): string {
  return `;(function () {
'use strict'
var key = ${JSON.stringify(key)}
// The visual can read the document, so take the key out of it.
document.currentScript.textContent = ''
// Kept from before the visual can replace them: with the callback it could send one tap again and again.
var page = window.parent.parent, later = window.setTimeout
var style = document.createElement('style')
style.textContent = ${JSON.stringify(OPEN_IMAGE_CSS)}
document.head.appendChild(style)
var TAPS = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']
var listening = new WeakSet()
var addListener = EventTarget.prototype.addEventListener
EventTarget.prototype.addEventListener = function (type) {
  if (this && TAPS.indexOf(type) !== -1) listening.add(this)
  return addListener.apply(this, arguments)
}
// Body and document listeners often serve the whole visual, so they only count when they act on the tap.
function hasOwnTap(node) {
  for (; node && node !== document.body; node = node.parentElement) {
    if (listening.has(node) || node.matches('a,button,label,summary,[role=button],[role=link]')) return true
    for (var i = 0; i < TAPS.length; i++) if (node['on' + TAPS[i]]) return true
  }
  return false
}
var tapped, src, alt, changed, pressedAt = Infinity
var changes = new MutationObserver(function () { changed = true })
window.addEventListener('pointerdown', function (event) { pressedAt = event.timeStamp }, true)
window.addEventListener('pointercancel', function () { pressedAt = Infinity }, true)
window.addEventListener('click', function (event) {
  var image = event.target, longPress = event.timeStamp - pressedAt >= 400
  tapped = null
  if (event.isTrusted) pressedAt = Infinity
  changes.disconnect()
  if (!event.isTrusted || longPress || image.tagName !== 'IMG' || hasOwnTap(image)) return
  // Read it now, because the visual may swap the source as it handles the tap.
  tapped = event
  // The attribute, unless srcset chose another source: a parsed URL writes a line break in base64 as %0A.
  src = image.currentSrc === image.src ? (image.getAttribute('src') || '').trim() : image.currentSrc
  alt = image.alt
  changed = false
  changes.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
}, true)
window.addEventListener('click', function (event) {
  if (tapped !== event) return
  // After every handler of the visual: one that cancelled the tap or changed the page has used it.
  later(function () {
    changes.disconnect()
    if (!event.defaultPrevented && !changed) page.postMessage({ type: ${JSON.stringify(NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE)}, channel: key, src: src, alt: alt }, '*')
  }, 0)
})
})()`
}

/**
 * The tapped picture, or null for anything else. Only inline image data passes, so a visual cannot point
 * the host at a file or address of its choosing.
 */
export function readNativeChatVisualOpenImage(
  data: unknown,
  key: string
): { src: string; alt: string } | null {
  if (
    typeof data !== 'object' ||
    data === null ||
    !('channel' in data) ||
    data.channel !== key ||
    !('type' in data) ||
    data.type !== NATIVE_CHAT_VISUAL_OPEN_IMAGE_TYPE ||
    !('src' in data) ||
    typeof data.src !== 'string' ||
    data.src.length > MAX_IMAGE_LENGTH ||
    !/^data:image\//i.test(data.src)
  ) {
    return null
  }
  const src = validateRasterImageDataUri(data.src)
  const alt = 'alt' in data && typeof data.alt === 'string' ? data.alt : ''
  return src === null ? null : { src, alt: alt.trim().slice(0, MAX_IMAGE_ALT_LENGTH) }
}
