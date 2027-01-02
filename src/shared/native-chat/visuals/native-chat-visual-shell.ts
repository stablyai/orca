/** Shared Electron-free sandbox document. Parse CSP before visual markup so later HTML cannot loosen it. */

import { BOT_ITEM_TARGET, botItemReferenceNumber } from '../../bots/items/bot-item-references'
import { PANEL_DESIGN_TOKEN_ALLOWLIST } from '../../plugins/frames/plugin-panel-design-tokens'
import { NATIVE_CHAT_VISUAL_CSP, nativeChatVisualIsolatedCsp } from './native-chat-visual-csp'
import { NATIVE_CHAT_VISUAL_STORAGE_SCRIPT } from './native-chat-visual-storage'
import { nativeChatVisualThemeCss, type NativeChatVisualTheme } from './native-chat-visual-theme'
export type { NativeChatVisualTheme } from './native-chat-visual-theme'

export {
  NATIVE_CHAT_VISUAL_CDN_ORIGINS,
  NATIVE_CHAT_VISUAL_CSP,
  nativeChatVisualIsolatedCsp
} from './native-chat-visual-csp'

// Set about:srcdoc base before CSP to keep #links inside the frame; subsequent base-uri none rejects visual-supplied overrides.
const INERT_BASE = '<base href="about:srcdoc">'

/** Frame names carry this prefix so the main process registers them before content runs. */
export const NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX = 'orca-chat-visual:'

const NATIVE_CHAT_VISUAL_SIZE_TYPE = 'orca-visual-size'
const NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE = 'orca-visual-open-link'
const NATIVE_CHAT_VISUAL_THEME_TYPE = 'orca-visual-theme'
const NATIVE_CHAT_VISUAL_PING_TYPE = 'orca-visual-ping'
const NATIVE_CHAT_VISUAL_PONG_TYPE = 'orca-visual-pong'
const NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE = 'orca-visual-reader-scroll'
/** Visuals' own wait for an answer: at 1 s, a busy visual in WebKit answered too late. */
export const NATIVE_CHAT_VISUAL_PONG_TIMEOUT_MS = 5_000

const NATIVE_CHAT_VISUAL_MIN_HEIGHT = 80
const NATIVE_CHAT_VISUAL_MAX_HEIGHT = 4000
const MAX_LINK_LENGTH = 2048

/** Theme variables a visual may style against: the plugin panel set plus the chart series. */
export const NATIVE_CHAT_VISUAL_THEME_TOKENS = [
  ...PANEL_DESIGN_TOKEN_ALLOWLIST,
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5'
] as const

export const NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH = 'nativeChat:publishVisualGuestTheme'
export const NATIVE_CHAT_VISUAL_GUEST_THEME_READ = 'nativeChat:readVisualGuestTheme'
export const NATIVE_CHAT_VISUAL_GUEST_THEME_UPDATE = 'nativeChat:visualGuestThemeChanged'

export type NativeChatVisualGuestTheme = { css: string; colorScheme: 'light' | 'dark' }

// Grow frames to fit, hide their scrollbar unless capped, and inherit the thread background; later visual CSS may override defaults.
// Fitted frames get their gutter from the host: padding in here would make 100vh content grow its own frame.
function visualBaseCss(fitFrame: boolean): string {
  const scrollbars = fitFrame
    ? '}html:not(.orca-visual-capped){scrollbar-width:none}html:not(.orca-visual-capped)::-webkit-scrollbar{display:none}'
    : '}'
  const gutter = fitFrame ? '' : ';padding:16px;box-sizing:border-box'
  return `html{background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5${scrollbars}body{margin:0${gutter}}code,pre,kbd,samp{font-family:var(--font-mono)}`
}

export const nativeChatVisualGuestTheme = (
  theme: NativeChatVisualTheme
): NativeChatVisualGuestTheme => ({
  css: nativeChatVisualThemeCss(theme) + visualBaseCss(false),
  colorScheme: theme.colorScheme
})

function bootstrapScript(channel: string, itemClickKey?: string): string {
  const constants = JSON.stringify({
    channel,
    size: NATIVE_CHAT_VISUAL_SIZE_TYPE,
    link: NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE,
    itemTarget: BOT_ITEM_TARGET.source,
    itemClickKey,
    theme: NATIVE_CHAT_VISUAL_THEME_TYPE,
    ping: NATIVE_CHAT_VISUAL_PING_TYPE,
    pong: NATIVE_CHAT_VISUAL_PONG_TYPE,
    scroll: NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE,
    maxHeight: NATIVE_CHAT_VISUAL_MAX_HEIGHT
  })
  // Check wheel boundaries before default scrolling, then honor visual handlers that cancel the event.
  // A column-reverse scroller's range is [-remaining, 0]; scrollTop may be fractional at either end.
  // The capped class is a one-way latch against classic-scrollbar width oscillation near maxHeight.
  // So never measure at 0px wide, where wrapped text is falsely tall; the resize listener measures again.
  // Plain ES5 so it runs before, and independent of, anything the visual loads.
  return `(function () {
'use strict'
var cs = document.currentScript
if (cs) {
  cs.removeAttribute('nonce')
  try { cs.nonce = '' } catch (_) {}
  cs.remove() // Keep the item click key out of the DOM seen by visual scripts.
}
var cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]')
if (cspMeta && cspMeta.parentNode) cspMeta.parentNode.removeChild(cspMeta)
var C = ${constants}
var itemTarget = new RegExp(C.itemTarget)
var host = window.parent
function send(message) {
  message.channel = C.channel
  try { host.postMessage(message, '*') } catch (_) {}
}
// Containment: a visual is a document, never a browsing context. The host also refuses navigation.
if (window.navigation && typeof window.navigation.addEventListener === 'function') {
  window.navigation.addEventListener('navigate', function (event) {
    if (!event.hashChange && event.cancelable) event.preventDefault()
  })
}
// Keep open configurable for visual declarations; the iframe sandbox blocks popups.
try { window.open = function () { return null } } catch (_) {}
// Remove WebRTC constructors from this window's top realm (isolated visuals also block child scripts via nonce CSP).
var rtcNames = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']
for (var r = 0; r < rtcNames.length; r++) {
  try { Object.defineProperty(window, rtcNames[r], { value: undefined, writable: false, configurable: false }) } catch (_) {}
}
// Read the browser's target before visual handlers can change the link or replace DOM methods.
var pathOf = Function.prototype.call.bind(Event.prototype.composedPath)
var closest = Function.prototype.call.bind(Element.prototype.closest)
var matches = Function.prototype.call.bind(Element.prototype.matches)
var attribute = Function.prototype.call.bind(Element.prototype.getAttribute)
var postItem = host.postMessage.bind(host)
var pressedLink = null, enterLink
function linkAt(event) {
  var node = pathOf(event)[0]
  if (!node || node.nodeType !== 1) return null
  var anchor = closest(node, 'a[href], button, input, select, textarea, [role="button"]')
  if (!anchor || !matches(anchor, 'a[href]')) return null
  return { anchor: anchor, href: attribute(anchor, 'href') || '' }
}
window.addEventListener('keydown', function (event) {
  if (event.isTrusted && event.key === 'Enter') enterLink = linkAt(event)
}, true)
window.addEventListener('keyup', function (event) {
  if (event.isTrusted && event.key === 'Enter') enterLink = undefined
}, true)
window.addEventListener('click', function (event) {
  var link = linkAt(event)
  if (!link) return
  var href = link.href
  if (href.charAt(0) === '#') return
  event.preventDefault()
  if (!event.isTrusted) return
  if (itemTarget.test(href)) {
    // A live visual can change between press and click. Assistive clicks may have no press.
    var start = event.detail ? pressedLink : enterLink
    if (start !== undefined && (!start || start.anchor !== link.anchor || start.href !== href)) return
    return postItem({ type: C.link, channel: C.channel, url: href, itemClickKey: C.itemClickKey }, '*')
  }
  var url
  try { url = new URL(href, document.baseURI) } catch (_) { return }
  if (url.protocol === 'http:' || url.protocol === 'https:') send({ type: C.link, url: url.href })
}, true)
document.addEventListener('submit', function (event) { event.preventDefault() }, true)
// Only the host window may restyle the visual, or ask whether this document still runs the shell.
var themeStyle = document.getElementById('orca-visual-theme')
window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== host || !data || data.channel !== C.channel) return
  if (data.type === C.ping) return send({ type: C.pong, id: data.id })
  if (data.type !== C.theme || typeof data.css !== 'string' || !themeStyle) return
  themeStyle.textContent = data.css
  document.documentElement.classList.toggle('dark', data.colorScheme === 'dark')
  measure(true)
})
function wheelCanLeaveVisual(event) {
  var path = event.composedPath()
  for (var i = 0; i < path.length; i++) {
    var node = path[i]
    if (node.nodeType !== 1) continue
    var style = window.getComputedStyle(node), overflow = style.overflowY
    if (node !== document.scrollingElement && overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue
    if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return false
    if (overflow === 'hidden' || overflow === 'clip') continue
    var remaining = node.scrollHeight - node.clientHeight
    var top = /flex/.test(style.display) && style.flexDirection === 'column-reverse' ? -remaining : 0
    if (remaining > 0 && (event.deltaY < 0 ? node.scrollTop > top + 1 : node.scrollTop < top + remaining - 1)) return false
  }
  return true
}
window.addEventListener('wheel', function (event) {
  if (event.ctrlKey || !event.deltaY || !wheelCanLeaveVisual(event)) return
  setTimeout(function () {
    if (!event.defaultPrevented) send({ type: C.scroll, input: 'wheel', deltaY: event.deltaY })
  }, 0)
}, { capture: true, passive: true })
window.addEventListener('touchmove', function () { send({ type: C.scroll, input: 'touch' }) }, { capture: true, passive: true })
// The transcript never hears a press here; like a press on chat text, it makes the view the reader's.
window.addEventListener('pointerdown', function (event) {
  if (!event.isTrusted) return
  pressedLink = linkAt(event)
  send({ type: C.scroll, input: 'press' })
}, { capture: true, passive: true })
// Promote inlined data:/blob: lazy images so below-fold stacked images decode without scrolling.
function promoteEagerImages() {
  var imgs = document.querySelectorAll('img[loading]')
  for (var i = 0; i < imgs.length; i++) {
    var img = imgs[i], src = (img.getAttribute('src') || '').trim(), srcset = img.getAttribute('srcset') || ''
    if (/^(?:data|blob):/i.test(src) || /(?:^|[\\s,])(?:data|blob):/i.test(srcset)) { img.loading = 'eager'; img.removeAttribute('loading') }
  }
}
// Height: report the document's own height whenever layout changes; the host fits the frame.
var reported = -1, pending = false
function measure(force, settleEmpty) {
  pending = false
  promoteEagerImages()
  if (window.innerWidth === 0) return window.addEventListener('resize', schedule, { once: true })
  var docEl = document.documentElement, body = document.body, height = docEl.getBoundingClientRect().height
  // Handle html { height: 100% } overflow without looping on a viewport-height body's own padding/border/margin.
  if (docEl.scrollHeight > docEl.clientHeight) {
    var skip = false
    if (body) {
      var bs = window.getComputedStyle(body), box = body.getBoundingClientRect().height
      var chrome = (parseFloat(bs.paddingTop) || 0) + (parseFloat(bs.paddingBottom) || 0) + (parseFloat(bs.borderTopWidth) || 0) + (parseFloat(bs.borderBottomWidth) || 0)
      var margin = (parseFloat(bs.marginTop) || 0) + (parseFloat(bs.marginBottom) || 0)
      skip = (chrome > 0 || margin > 0) && Math.abs((bs.boxSizing === 'border-box' ? box : box - chrome) - docEl.clientHeight) <= 1 && docEl.scrollHeight <= box + margin + 1
    }
    if (!skip) height = Math.max(height, docEl.scrollHeight)
  }
  if (body && body.scrollHeight > body.clientHeight) height = Math.max(height, body.getBoundingClientRect().height + (body.scrollHeight - body.clientHeight))
  height = Math.ceil(height)
  // An empty loaded page may still draw late. Offscreen frames can miss animation callbacks.
  if (!height && force === true && reported < 0 && document.readyState === 'complete') {
    reported = 0
    setTimeout(function () { if (reported === 0) measure(true, true) }, 5000)
  }
  if (!height && settleEmpty) height = window.innerHeight
  if (height > C.maxHeight) docEl.classList.add('orca-visual-capped')
  if ((force === true || height !== reported) && height > 0) { reported = height; send({ type: C.size, height: height }) }
}
function schedule() {
  if (pending) return
  pending = true
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(function () { measure(false) })
  else setTimeout(function () { measure(false) }, 16)
}
if (typeof ResizeObserver === 'function') {
  var observer = new ResizeObserver(schedule)
  observer.observe(document.documentElement)
  document.addEventListener('DOMContentLoaded', function () { if (document.body) observer.observe(document.body) })
}
// Content that overflows a fixed-size body changes no observed box, so watch the content too.
if (typeof MutationObserver === 'function') {
  document.addEventListener('DOMContentLoaded', function () { if (document.body) new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true }) })
}
document.addEventListener('load', schedule, true)
document.addEventListener('error', schedule, true)
document.addEventListener('DOMContentLoaded', schedule)
window.addEventListener('load', schedule)
if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule)
})()`
}

/** A fresh channel for one visual document. */
export function newNativeChatVisualChannel(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Build per-document srcdoc; unique channel tags every shell message so the host can reject other documents’ traffic. */
export function buildNativeChatVisualDocument(args: {
  html: string
  channel: string
  itemClickKey?: string
  theme: NativeChatVisualTheme
  /** Only true when no local host images were resolved for this page; defaults false (fail-closed). */
  allowExternalOrigins?: boolean
}): string {
  const scheme = args.theme.colorScheme === 'dark' ? 'dark' : 'light'
  const allowExternal = args.allowExternalOrigins === true
  const scriptNonce = allowExternal ? null : newNativeChatVisualChannel()
  const csp = allowExternal
    ? NATIVE_CHAT_VISUAL_CSP
    : nativeChatVisualIsolatedCsp(scriptNonce ?? undefined)
  const scriptOpen = scriptNonce ? `<script nonce="${scriptNonce}">` : '<script>'
  return `<!doctype html>
<html class="${scheme}">
<head>
<meta charset="utf-8">
${INERT_BASE}
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style id="orca-visual-theme">${nativeChatVisualThemeCss(args.theme)}</style>
<style>${visualBaseCss(true)}</style>
${scriptOpen}${NATIVE_CHAT_VISUAL_STORAGE_SCRIPT}${bootstrapScript(args.channel, args.itemClickKey)}</script>
</head>
${args.html}`
}

type NativeChatVisualFrameMessage =
  | { kind: 'size'; height: number }
  | { kind: 'open-link'; url: string }
  | { kind: 'open-item'; url: string; number: number }
  /** Forwarded input; the host checks whether the transcript actually moved. */
  | { kind: 'reader-scroll'; input: 'wheel'; deltaY: number }
  | { kind: 'reader-scroll'; input: 'touch' }
  | { kind: 'reader-scroll'; input: 'press' }

/** A message from a visual's shell, validated; null for anything else. */
export function readNativeChatVisualFrameMessage(
  data: unknown,
  channel: string,
  itemClickKey?: string
): NativeChatVisualFrameMessage | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  if (!('channel' in data) || data.channel !== channel || !('type' in data)) {
    return null
  }
  if (data.type === NATIVE_CHAT_VISUAL_SIZE_TYPE) {
    const height = 'height' in data ? data.height : undefined
    return typeof height === 'number' && Number.isFinite(height) && height > 0
      ? { kind: 'size', height }
      : null
  }
  if (data.type === NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE) {
    const input = 'input' in data ? data.input : undefined
    if (input === 'touch' || input === 'press') {
      return { kind: 'reader-scroll', input }
    }
    const deltaY = 'deltaY' in data ? data.deltaY : undefined
    return input === 'wheel' &&
      typeof deltaY === 'number' &&
      Number.isFinite(deltaY) &&
      deltaY !== 0
      ? { kind: 'reader-scroll', input, deltaY }
      : null
  }
  if (data.type === NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE) {
    const url = 'url' in data ? data.url : undefined
    if (typeof url !== 'string' || url.length > MAX_LINK_LENGTH) {
      return null
    }
    const number = botItemReferenceNumber(url)
    if (number !== null) {
      if (!itemClickKey || !('itemClickKey' in data) || data.itemClickKey !== itemClickKey) {
        return null
      }
      return { kind: 'open-item', url, number }
    }
    try {
      const parsed = new URL(url)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
        ? { kind: 'open-link', url: parsed.href }
        : null
    } catch {
      return null
    }
  }
  return null
}

/** The ping id a visual's shell answered on `channel`, or null for anything else. */
export function readNativeChatVisualPong(data: unknown, channel: string): number | null {
  if (typeof data !== 'object' || data === null || !('channel' in data) || !('type' in data)) {
    return null
  }
  if (data.channel !== channel || data.type !== NATIVE_CHAT_VISUAL_PONG_TYPE) {
    return null
  }
  const id = 'id' in data ? data.id : undefined
  return typeof id === 'number' && Number.isSafeInteger(id) ? id : null
}

export function clampNativeChatVisualHeight(height: number): number {
  return Math.min(
    NATIVE_CHAT_VISUAL_MAX_HEIGHT,
    Math.max(NATIVE_CHAT_VISUAL_MIN_HEIGHT, Math.round(height))
  )
}

export function nativeChatVisualPingMessage(
  id: number,
  channel: string
): { type: string; channel: string; id: number } {
  return { type: NATIVE_CHAT_VISUAL_PING_TYPE, channel, id }
}

export function nativeChatVisualThemeMessage(
  theme: NativeChatVisualTheme,
  channel: string
): { type: string; channel: string; css: string; colorScheme: 'light' | 'dark' } {
  return {
    type: NATIVE_CHAT_VISUAL_THEME_TYPE,
    channel,
    css: nativeChatVisualThemeCss(theme),
    colorScheme: theme.colorScheme
  }
}
