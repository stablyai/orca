/** The script every visual document runs first, and the messages it exchanges with its host. */
export const NATIVE_CHAT_VISUAL_SIZE_TYPE = 'orca-visual-size'
export const NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE = 'orca-visual-open-link'
export const NATIVE_CHAT_VISUAL_THEME_TYPE = 'orca-visual-theme'
export const NATIVE_CHAT_VISUAL_PING_TYPE = 'orca-visual-ping'
export const NATIVE_CHAT_VISUAL_PONG_TYPE = 'orca-visual-pong'
export const NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE = 'orca-visual-reader-scroll'
/** Named after MCP Apps' JSON-RPC request, so the same frame can host MCP Apps later. */
export const NATIVE_CHAT_VISUAL_PROMPT_METHOD = 'ui/message'
export const NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH = 4000

/** Plain ES5 so it runs before, and independent of, anything the visual loads. */
export function nativeChatVisualFrameScript(channel: string, gestureKey: string): string {
  const constants = JSON.stringify({
    channel,
    gestureKey,
    size: NATIVE_CHAT_VISUAL_SIZE_TYPE,
    link: NATIVE_CHAT_VISUAL_OPEN_LINK_TYPE,
    theme: NATIVE_CHAT_VISUAL_THEME_TYPE,
    ping: NATIVE_CHAT_VISUAL_PING_TYPE,
    pong: NATIVE_CHAT_VISUAL_PONG_TYPE,
    scroll: NATIVE_CHAT_VISUAL_READER_SCROLL_TYPE,
    prompt: NATIVE_CHAT_VISUAL_PROMPT_METHOD,
    maxPrompt: NATIVE_CHAT_VISUAL_PROMPT_MAX_LENGTH
  })
  // Check wheel boundaries before default scrolling, then honor visual handlers that cancel the event.
  // A column-reverse scroller's range is [-remaining, 0]; scrollTop may be fractional at either end.
  return `(function () {
'use strict'
var C = ${constants}
// The host trusts a link or prompt only with this key, which goes out once per trusted press inside
// this document. It lives only in this closure: the script removes itself before the visual's own run.
var key = C.gestureKey
try { document.currentScript.remove() } catch (_) {}
var clock = Date.now
var pressedAt = -Infinity
// A held key repeats without a new press; a screen reader's activation arrives as a click alone.
function pressed(event) { if (event.isTrusted && !event.repeat) pressedAt = clock() }
window.addEventListener('pointerdown', pressed, true)
window.addEventListener('keydown', pressed, true)
window.addEventListener('click', pressed, true)
function takeGesture() {
  if (clock() - pressedAt > 5000) return null
  pressedAt = -Infinity
  return key
}
var host = window.parent
// Nested under the phone shell's relay, the page that hosts the chat sits above it.
var page = window.top !== host ? window.top : null
// Each message is one literal with its channel: assigning a field later would run any setter the visual put on Object.prototype.
function send(message) {
  try { host.postMessage(message, '*') } catch (_) { return false }
  // The page has no use for scroll input; only the desktop host forwards it to the transcript.
  if (page && message.type !== C.scroll) try { page.postMessage(message, '*') } catch (_) { return false }
  return true
}
// sendPrompt(text): the host sends text as the user's visible message, only after a click or key press here.
var request = null
var nextRequest = 1
window.sendPrompt = function (text) {
  return new Promise(function (resolve, reject) {
    if (request) return reject(new Error('A follow-up is already being sent'))
    text = String(text)
    if (text.length > C.maxPrompt) return reject(new Error('The message is longer than ' + C.maxPrompt + ' characters'))
    var params = { role: 'user', content: [{ type: 'text', text: text }] }
    request = { id: nextRequest++, resolve: resolve, reject: reject }
    if (!send({ channel: C.channel, jsonrpc: '2.0', id: request.id, method: C.prompt, params: params, gesture: takeGesture() })) {
      request = null
      reject(new Error('The follow-up could not be sent'))
    }
  })
}
window.openLink = function (url) {
  try { send({ channel: C.channel, type: C.link, url: new URL(String(url), document.baseURI).href, gesture: takeGesture() }) } catch (_) {}
}
// Containment: a visual is a document, never a browsing context. The host also refuses navigation.
if (window.navigation && typeof window.navigation.addEventListener === 'function') {
  window.navigation.addEventListener('navigate', function (event) {
    if (!event.hashChange && event.cancelable) event.preventDefault()
  })
}
// Keep open configurable for visual declarations; the iframe sandbox blocks popups.
try { window.open = function () { return null } } catch (_) {}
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
  if (url.protocol === 'http:' || url.protocol === 'https:') send({ channel: C.channel, type: C.link, url: url.href, gesture: takeGesture() })
}, true)
document.addEventListener('submit', function (event) { event.preventDefault() }, true)
// Only the host window may restyle the visual, or ask whether this document still runs the shell.
var themeStyle = document.getElementById('orca-visual-theme')
window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== host || !data || data.channel !== C.channel) return
  if (data.type === C.ping) return send({ channel: C.channel, type: C.pong, id: data.id })
  if (request && data.jsonrpc === '2.0' && data.id === request.id) {
    var answered = request
    request = null
    if (data.error) answered.reject(new Error(String(data.error.message || 'Not sent')))
    else answered.resolve()
    return
  }
  if (data.type !== C.theme || typeof data.css !== 'string' || !themeStyle) return
  themeStyle.textContent = data.css
  document.documentElement.classList.toggle('dark', data.colorScheme === 'dark')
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
    if (!event.defaultPrevented) send({ channel: C.channel, type: C.scroll, input: 'wheel', deltaY: event.deltaY })
  }, 0)
}, { capture: true, passive: true })
window.addEventListener('touchmove', function () { send({ channel: C.channel, type: C.scroll, input: 'touch' }) }, { capture: true, passive: true })
// Height: report the document's own height whenever layout changes; the host fits the frame.
var reported = -1
var pending = false
function measure() {
  pending = false
  var height = document.documentElement.getBoundingClientRect().height
  var body = document.body
  // A page pinned to the frame (html/body height 100%) overflows its body instead of growing it;
  // add only what overflows, so a padded full-height body does not grow the frame by itself.
  if (body && body.scrollHeight > body.clientHeight) height += body.scrollHeight - body.clientHeight
  height = Math.ceil(height)
  if (height !== reported && height > 0) {
    reported = height
    send({ channel: C.channel, type: C.size, height: height })
  }
}
function schedule() {
  if (pending) return
  pending = true
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure)
  else setTimeout(measure, 16)
}
if (typeof ResizeObserver === 'function') {
  var observer = new ResizeObserver(schedule)
  observer.observe(document.documentElement)
  document.addEventListener('DOMContentLoaded', function () { if (document.body) observer.observe(document.body) })
}
// Content that overflows a fixed-size body changes no observed box, so watch the content too.
if (typeof MutationObserver === 'function') {
  document.addEventListener('DOMContentLoaded', function () {
    if (document.body) new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
  })
}
document.addEventListener('DOMContentLoaded', schedule)
window.addEventListener('load', schedule)
if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule)
})()`
}
