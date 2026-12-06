/** The document a view's frame loads: the content policy, then Orca's bootstrap, then the view's own HTML. */

import { isMcpAppRecord } from './mcp-app-protocol'

/** Frame names carry this prefix so the main process knows the frame before its content runs. */
export const MCP_APP_VIEW_FRAME_NAME_PREFIX = 'orca-mcp-app-view:'
/** Never allow-same-origin: without it the view has no origin, so none of Orca's storage or pages. */
export const MCP_APP_VIEW_SANDBOX = 'allow-scripts allow-forms'

const MAX_LINK_LENGTH = 2048
const SHELL_READER_SCROLL = 'reader-scroll'
const SHELL_OPEN_LINK = 'open-link'

// Keeps #links inside the frame; the policy's base-uri then refuses a base the view supplies.
const INERT_BASE = '<base href="about:srcdoc">'

/** A fresh channel for one view document: it tags the bootstrap's own messages. */
export function newMcpAppViewChannel(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Plain ES5 so it runs before, and independent of, anything the view loads.
function bootstrapScript(channel: string): string {
  const constants = JSON.stringify({ channel, scroll: SHELL_READER_SCROLL, link: SHELL_OPEN_LINK })
  return `(function () {
'use strict'
var C = ${constants}
var host = window.parent
function send(message) {
  message.orcaMcpAppShell = C.channel
  try { host.postMessage(message, '*') } catch (_) {}
}
// A frame without an origin throws on storage; views read it at load, so give them one that forgets.
function memoryStorage() {
  var items = {}
  return {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(items, key) ? items[key] : null },
    setItem: function (key, value) { items[String(key)] = String(value) },
    removeItem: function (key) { delete items[key] },
    clear: function () { items = {} },
    key: function (index) { var keys = Object.keys(items); return index < keys.length ? keys[index] : null },
    get length() { return Object.keys(items).length }
  }
}
var storageNames = ['localStorage', 'sessionStorage']
for (var s = 0; s < storageNames.length; s++) {
  var usable = false
  try { usable = !!window[storageNames[s]] } catch (_) {}
  if (!usable) {
    try { Object.defineProperty(window, storageNames[s], { value: memoryStorage(), configurable: true }) } catch (_) {}
  }
}
try { void document.cookie } catch (_) {
  try { Object.defineProperty(document, 'cookie', { get: function () { return '' }, set: function () {}, configurable: true }) } catch (_) {}
}
// Containment: a view is a document, never a browsing context. The host also refuses navigation.
if (window.navigation && typeof window.navigation.addEventListener === 'function') {
  window.navigation.addEventListener('navigate', function (event) {
    if (!event.hashChange && event.cancelable) event.preventDefault()
  })
}
try { window.open = function () { return null } } catch (_) {}
var rtcNames = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']
for (var r = 0; r < rtcNames.length; r++) {
  try { Object.defineProperty(window, rtcNames[r], { value: undefined, writable: false, configurable: false }) } catch (_) {}
}
document.addEventListener('click', function (event) {
  var node = event.target
  while (node && node.nodeType !== 1) node = node.parentNode
  var anchor = node && node.closest ? node.closest('a[href]') : null
  if (!anchor) return
  var href = anchor.getAttribute('href') || ''
  if (href.charAt(0) === '#') return
  event.preventDefault()
  if (!event.isTrusted) return
  var url
  try { url = new URL(href, document.baseURI) } catch (_) { return }
  if (url.protocol === 'http:' || url.protocol === 'https:') send({ type: C.link, url: url.href })
}, true)
document.addEventListener('submit', function (event) { event.preventDefault() }, true)
// The frame swallows wheel and touch input, so say when the view did not use it: the reader may be following the end.
function wheelCanLeaveView(event) {
  var path = event.composedPath()
  for (var i = 0; i < path.length; i++) {
    var node = path[i]
    if (node.nodeType !== 1) continue
    var style = window.getComputedStyle(node), overflow = style.overflowY
    if (node !== document.scrollingElement && overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue
    if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return false
    if (overflow === 'hidden' || overflow === 'clip') continue
    var remaining = node.scrollHeight - node.clientHeight
    if (remaining > 0 && (event.deltaY < 0 ? node.scrollTop > 1 : node.scrollTop < remaining - 1)) return false
  }
  return true
}
window.addEventListener('wheel', function (event) {
  if (event.ctrlKey || !event.deltaY || !wheelCanLeaveView(event)) return
  setTimeout(function () {
    if (!event.defaultPrevented) send({ type: C.scroll, input: 'wheel', deltaY: event.deltaY })
  }, 0)
}, { capture: true, passive: true })
window.addEventListener('touchmove', function () { send({ type: C.scroll, input: 'touch' }) }, { capture: true, passive: true })
// The channel tags this script's own messages; the view must not read it from the page's text.
try { var self = document.currentScript; if (self && self.parentNode) self.parentNode.removeChild(self) } catch (_) {}
})()`
}

// The policy is written into an attribute; admitted sources hold none of these, this is the floor.
function attributeText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/**
 * The srcdoc of a view's frame. The policy is parsed before any byte of the view, so a policy the
 * view carries can only narrow it.
 */
export function buildMcpAppViewDocument(args: {
  html: string
  csp: string
  channel: string
}): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${INERT_BASE}
<meta http-equiv="Content-Security-Policy" content="${attributeText(args.csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>${bootstrapScript(args.channel)}</script>
</head>
${args.html}`
}

export type McpAppViewShellMessage =
  | { kind: 'open-link'; url: string }
  /** Forwarded input; the host checks whether the transcript actually moved. */
  | { kind: 'reader-scroll'; input: 'wheel'; deltaY: number }
  | { kind: 'reader-scroll'; input: 'touch' }

export function readMcpAppViewLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_LINK_LENGTH) {
    return null
  }
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

/** A message from Orca's bootstrap in a view's document, validated; null for anything else. */
export function readMcpAppViewShellMessage(
  data: unknown,
  channel: string
): McpAppViewShellMessage | null {
  if (!isMcpAppRecord(data) || data.orcaMcpAppShell !== channel) {
    return null
  }
  if (data.type === SHELL_OPEN_LINK) {
    const url = readMcpAppViewLink(data.url)
    return url ? { kind: 'open-link', url } : null
  }
  if (data.type !== SHELL_READER_SCROLL) {
    return null
  }
  if (data.input === 'touch') {
    return { kind: 'reader-scroll', input: 'touch' }
  }
  const { deltaY } = data
  return data.input === 'wheel' &&
    typeof deltaY === 'number' &&
    Number.isFinite(deltaY) &&
    deltaY !== 0
    ? { kind: 'reader-scroll', input: 'wheel', deltaY }
    : null
}
