// The srcdoc an MCP App runs in: its CSP is parsed first, then a bootstrap binds the bridge to this document.

import type { McpAppCsp } from './native-chat-mcp-app'

export const MCP_APP_DOCUMENT_HANDSHAKE = 'orca-mcp-app-document'

/** Only declared origins; never Orca's own, and no nested frames, which the host frame guard blocks. */
export function mcpAppContentSecurityPolicy(csp: McpAppCsp | undefined): string {
  const resources = csp?.resourceDomains?.join(' ') ?? ''
  const listOr = (domains: string[] | undefined, fallback: string): string =>
    domains?.length ? domains.join(' ') : fallback
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`.trim(),
    `style-src 'unsafe-inline' ${resources}`.trim(),
    `img-src data: blob: ${resources}`.trim(),
    `font-src data: ${resources}`.trim(),
    `media-src data: blob: ${resources}`.trim(),
    `connect-src ${listOr(csp?.connectDomains, "'none'")}`,
    "frame-src 'none'",
    "object-src 'none'",
    `base-uri ${listOr(csp?.baseUriDomains, "'none'")}`,
    "form-action 'none'"
  ].join('; ')
}

const escapeAttribute = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

/**
 * Runs before the app's own code. It hands the host a private port, so the host answers only this
 * document, and confirms over it that the document is still alive before the host acts on any
 * message: a page the frame navigated to never gets the port. `document.open()` clears listeners
 * on the same Document, which the check event catches. WebRTC, which CSP doesn't govern, is gone.
 * Opaque documents throw on cookie reads that analytics expect to return ''. Nothing here stops the
 * app navigating its own frame (an opaque document gets no `navigate` events): on desktop the main
 * process's frame guard blocks it, and on the web client the frame may leave, as any page's can.
 */
function bootstrapScript(proof: string): string {
  return `<script>(function(){
["RTCPeerConnection","webkitRTCPeerConnection"].forEach(function(n){try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false});}catch(e){}});
try{void document.cookie;}catch(e){if(e&&e.name==="SecurityError"){Object.defineProperty(document,"cookie",{configurable:true,get:function(){return "";},set:function(){}});}}
// A frame without an origin throws on storage; views read it at load, so give them one that forgets.
function memoryStorage() {
  var items = Object.create(null)
  var api = {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(items, key) ? items[key] : null },
    setItem: function (key, value) { items[String(key)] = String(value) },
    removeItem: function (key) { delete items[key] },
    clear: function () { items = Object.create(null) },
    key: function (index) { var keys = Object.keys(items); return index < keys.length ? keys[index] : null },
    get length() { return Object.keys(items).length }
  }
  return new Proxy(api, {
    get: function (target,key) { return key in target ? target[key] : items[key] },
    set: function (_,key,value) { api.setItem(key,value); return true },
    deleteProperty: function (_,key) { api.removeItem(key); return true },
    ownKeys: function () { return Object.keys(items) },
    getOwnPropertyDescriptor: function (_,key) {
      if (key in items) return { configurable: true, enumerable: true, writable: true, value: items[key] }
    }
  })
}
var storageNames = ['localStorage', 'sessionStorage']
for (var s = 0; s < storageNames.length; s++) {
  var usable = false
  try { usable = !!window[storageNames[s]] } catch (_) {}
  if (!usable) {
    try { Object.defineProperty(window, storageNames[s], { value: memoryStorage(), configurable: true }) } catch (_) {}
  }
}
var host=window.parent,channel=new MessageChannel(),port=channel.port1,live=true;
var post=port.postMessage.bind(port),close=port.close.bind(port);
var afterInput=window.setTimeout.bind(window);
var check=new Event("orca-mcp-app-document-check"),confirmed=false;
var checkDocument=document.dispatchEvent.bind(document);
document.addEventListener(check.type,function(event){if(event===check)confirmed=true;},true);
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
function reader(value,at){if(live)post({reader:value,at:at,proof:${JSON.stringify(proof)}})}
window.addEventListener('wheel',function(event){
if(!event.isTrusted||event.ctrlKey||!event.deltaY||!wheelCanLeaveView(event))return;
var delta=event.deltaY, at=performance.timeOrigin+event.timeStamp;
afterInput(function(){if(!event.defaultPrevented)reader(delta,at)},0)
},{passive:true});
window.addEventListener('keydown',function(event){
if(!event.isTrusted||event.key!=='Escape'||event.isComposing)return;
afterInput(function(){if(!event.defaultPrevented)reader('escape')},0)
});
window.addEventListener('touchmove',function(event){if(event.isTrusted)reader('touch')},{passive:true});
// Bracket the app's own postMessages on the same FIFO channel, including delegated click handlers.
var sendToHost=host.postMessage.bind(host), click=0, anchor;
window.addEventListener('click',function(event){
if(!event.isTrusted)return;
var id=++click, current=anchor={url:null};
sendToHost({anchorStart:id,proof:${JSON.stringify(proof)}},"*");
// Give a handler that defers its explicit request by one task the same priority.
afterInput(function(){afterInput(function(){
if(live)sendToHost({anchorEnd:id,proof:${JSON.stringify(proof)},url:current.url},"*");
},0)},0);
},true);
document.addEventListener('click',function(event){
if(!event.isTrusted||event.defaultPrevented)return;
var link=event.target.closest&&event.target.closest('a[href]');
if(!link||link.getAttribute('href').startsWith('#'))return;
event.preventDefault();
try{
var url=new URL(link.getAttribute('href'),document.baseURI);
if(url.protocol==='http:'||url.protocol==='https:')anchor.url=url.href;
}catch(e){}
});
document.currentScript.remove();
function stop(){if(!live)return;live=false;post({closed:true});close();}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
port.onmessage=function(event){
  var data=event.data;
  if(!live||!data)return;
  confirmed=false;checkDocument(check);
  if(!confirmed){stop();return;}
  if("alive" in data)post({alive:data.alive});
  else{
    var theme=data.message&&(data.message.params&&data.message.params.theme||data.message.result&&data.message.result.hostContext&&data.message.result.hostContext.theme);
    if(theme==="light"||theme==="dark")document.documentElement.style.colorScheme=theme;
    window.dispatchEvent(new MessageEvent("message",{data:data.message,origin:data.origin,source:host}));
  }
};
host.postMessage({orca:${JSON.stringify(MCP_APP_DOCUMENT_HANDSHAKE)},proof:${JSON.stringify(proof)}},"*",[channel.port2]);
})();</script>`
}

export function buildMcpAppDocument(input: {
  html: string
  csp: McpAppCsp | undefined
  colorScheme: 'light' | 'dark'
  /** Random per document; a stranger document can't name it in its handshake. */
  proof: string
}): string {
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(mcpAppContentSecurityPolicy(input.csp))}">`,
    // A meta tag, unlike an inline style, survives the app's own <html style>.
    `<meta name="color-scheme" content="${input.colorScheme}">`,
    bootstrapScript(input.proof)
  ].join('')
  // Ours leads: any character the app puts first, even a no-break space, would start the body and
  // move the policy out of the head, where the browser ignores it. Only the parser's whitespace
  // may precede the app's own doctype, which ours replaces.
  const doctype = /^\uFEFF?[\t\n\f\r ]*<!doctype[^>]*>/i.exec(input.html)
  return `<!doctype html>${head}${doctype ? input.html.slice(doctype[0].length) : input.html}`
}
