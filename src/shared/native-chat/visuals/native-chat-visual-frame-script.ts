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
// The host trusts a link or prompt only with this key, which goes out at most once per trusted input
// event, while that event is still being dispatched. It lives only in this closure: the script removes
// itself before the visual's own run, and no object carrying it is read or written after it is built.
var key = C.gestureKey
try { document.currentScript.remove() } catch (_) {}
// The browser's own accessors, bound now, so a visual that redefines them later can't answer for them.
var callOf = Function.prototype.call
function nativeGetter(type, name) {
  try { return callOf.bind(Object.getOwnPropertyDescriptor(type.prototype, name).get) } catch (_) { return function () { return 0 } }
}
var phaseOf = nativeGetter(typeof Event === 'function' ? Event : null, 'eventPhase')
var typeOf = nativeGetter(typeof Event === 'function' ? Event : null, 'type')
var repeatOf = nativeGetter(typeof KeyboardEvent === 'function' ? KeyboardEvent : null, 'repeat')
var pressing = null
// A held key repeats without a new press; a screen reader's activation arrives as a click alone.
function pressed(event) {
  if (event.isTrusted && !(typeOf(event) === 'keydown' && repeatOf(event))) pressing = event
}
var presses = ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup']
for (var i = 0; i < presses.length; i++) window.addEventListener(presses[i], pressed, true)
function takeGesture() {
  var event = pressing
  pressing = null
  // Event.NONE once dispatch ends: a timer or frame the visual starts from a press gets nothing.
  // A re-dispatched event is no longer trusted, so a saved press can't be replayed either.
  return event && event.isTrusted && phaseOf(event) !== 0 ? key : null
}
var host = window.parent
// Nested under the phone shell's relay, the page that hosts the chat sits above it.
var page = window.top !== host ? window.top : null
// Each message is one literal; reading or assigning a field afterwards would run accessors the visual put on Object.prototype.
function send(message, toPage) {
  try { host.postMessage(message, '*') } catch (_) { return false }
  if (page && toPage) try { page.postMessage(message, '*') } catch (_) { return false }
  return true
}
// sendPrompt(text): the host sends text as the user's visible message, only after a click or key press here.
var request = null
var nextRequest = 1
window.sendPrompt = function (text) {
  return new Promise(function (resolve, reject) {
    if (request) return reject(new Error('A follow-up is already being sent'))
    text = typeof text === 'string' ? text : '' + text
    if (text.length > C.maxPrompt) return reject(new Error('The message is longer than ' + C.maxPrompt + ' characters'))
    var params = { role: 'user', content: [{ type: 'text', text: text }] }
    request = { id: nextRequest++, resolve: resolve, reject: reject }
    if (!send({ channel: C.channel, jsonrpc: '2.0', id: request.id, method: C.prompt, params: params, gesture: takeGesture() }, true)) {
      request = null
      reject(new Error('The follow-up could not be sent'))
    }
  })
}
window.openLink = function (url) {
  try { send({ channel: C.channel, type: C.link, url: new URL(String(url), document.baseURI).href, gesture: takeGesture() }, true) } catch (_) {}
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
  if (url.protocol === 'http:' || url.protocol === 'https:') send({ channel: C.channel, type: C.link, url: url.href, gesture: takeGesture() }, true)
}, true)
document.addEventListener('submit', function (event) { event.preventDefault() }, true)
// Only the host window may restyle the visual, or ask whether this document still runs the shell.
var themeStyle = document.getElementById('orca-visual-theme')
window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== host || !data || data.channel !== C.channel) return
  if (data.type === C.ping) return send({ channel: C.channel, type: C.pong, id: data.id }, true)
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
    if (!event.defaultPrevented) send({ channel: C.channel, type: C.scroll, input: 'wheel', deltaY: event.deltaY }, false)
  }, 0)
}, { capture: true, passive: true })
window.addEventListener('touchmove', function () { send({ channel: C.channel, type: C.scroll, input: 'touch' }, false) }, { capture: true, passive: true })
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
    send({ channel: C.channel, type: C.size, height: height }, true)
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
