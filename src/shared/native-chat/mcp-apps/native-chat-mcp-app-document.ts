// The srcdoc an MCP App runs in: its CSP is parsed first, then a bootstrap binds the bridge to this document.

import { mcpAppDocumentClickScript } from './mcp-app-document-click'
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
function bootstrapScript(proof: string, marker: string): string {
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
    key: function (index) { return Object.keys(items)[index >>> 0] ?? null },
    get length() { return Object.keys(items).length }
  }
  return new Proxy(api, {
    get: function (target,key) { return key in target ? target[key] : items[key] },
    set: function (_,key,value) { api.setItem(key,value); return true },
    deleteProperty: function (_,key) { api.removeItem(key); return true },
    has: function (target,key) { return key in target || key in items },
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
function canChainScroll(event,delta) {
  var path = event.composedPath()
  for (var i = 0; i < path.length; i++) {
    var node = path[i]
    if (node.nodeType !== 1) continue
    var style = window.getComputedStyle(node), overflow = style.overflowY
    if (node !== document.scrollingElement && overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay' && overflow !== 'hidden') continue
    if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return false
    if (overflow === 'hidden' || overflow === 'clip') continue
    var remaining = node.scrollHeight - node.clientHeight
    var vertical = style.writingMode !== 'horizontal-tb'
    var reversed = vertical && (style.direction === 'rtl') !== (style.writingMode === 'sideways-lr')
    if(style.display === 'flex' || style.display === 'inline-flex'){
      var axis = vertical ? 'row' : 'column'
      if(style.flexDirection.startsWith(axis) ? style.flexDirection.endsWith('-reverse') : style.flexWrap === 'wrap-reverse')reversed=!reversed
    }
    var offset = node.scrollTop + (reversed ? remaining : 0)
    if (remaining > 0 && (delta < 0 ? offset > 0 : offset < remaining)) return false
  }
  return true
}
// Closed roots hide nested scrollers from the window's event path.
var closedRoots=new WeakMap(), attach=Element.prototype.attachShadow;
function observeRoot(root){
  if(root.mode!=='closed'||closedRoots.has(root.host))return;
  closedRoots.set(root.host,root);
  root.addEventListener('click',shadowClick,true);
  root.addEventListener('wheel',checkWheel,{passive:true,capture:true});
  root.addEventListener('touchmove',checkTouch,{passive:true,capture:true});
  watchCapture(root);
}
Element.prototype.attachShadow=function(options){
  var root=attach.call(this,options);
  observeRoot(root);
  return root;
};
function reader(value,at,touch,edge,nested){if(live)post({reader:value,at:at,touch:touch,edge:edge,nested:nested,proof:${JSON.stringify(proof)}})}
var blockedPan=new WeakSet();
function checkTouch(event){
  var wheel=wheels.get(event);
  if(!wheel)return;
  wheel.chain=wheel.chain&&canChainScroll(event,wheel.delta);
  for(var node of event.composedPath()){
    if(node.nodeType!==1)continue;
    var style=window.getComputedStyle(node);
    if(!/(auto|manipulation|pan-y)/.test(style.touchAction)&&!style.touchAction.includes(panDirection)){
      blockedPan.add(event);
      break;
    }
    if(node===document.scrollingElement||/^(auto|scroll|overlay|hidden)$/.test(style.overflowY))break;
  }
}
var wheels=new WeakMap();
function checkWheel(event){
  var wheel=wheels.get(event);
  if(!wheel)return;
  var path=event.composedPath();
  wheel.chain=wheel.chain&&canChainScroll(event,event.deltaY);
  wheel.edge=!path.slice(0,path.indexOf(event.currentTarget)).some(function(node){var root=closedRoots.get(node);return root&&root.childElementCount>0;});
}
function scrollInput(event,delta,touch){
  if(!delta)return;
  var wheel={chain:true,edge:false,delta:delta};
  wheels.set(event,wheel);
  if(touch){
    checkTouch(event);
    wheel.edge=!event.composedPath().some(function(node){return closedRoots.has(node);});
  }else{
    checkWheel(event);
  }
  var at=performance.timeOrigin+event.timeStamp;
  afterInput(function(){
    if((touch||wheel.chain)&&!event.defaultPrevented&&!blockedPan.has(event))reader(delta,at,touch,wheel.edge,!wheel.chain);
  },0);
}
window.addEventListener('wheel',function(event){
  if(event.isTrusted&&!event.ctrlKey)scrollInput(event,event.deltaY,false);
},{passive:true,capture:true});
var originTime=performance.timeOrigin;
function reportPress(event){
  if(!event.isTrusted)return;
  if(event.type==='pointerdown'&&event.pointerType!=='mouse')return;
  if(event.type==='pointerup'&&event.pointerType==='mouse')return;
  if(event.type==='keydown'&&(event.key==='Escape'||event.isComposing))return;
  reader('press',originTime+event.timeStamp);
}
['pointerdown','pointerup','touchend','keydown'].forEach(function(type){
  window.addEventListener(type,reportPress,{capture:true,passive:true});
});
window.addEventListener('keydown',function(event){
if(!event.isTrusted||event.key!=='Escape'||event.isComposing)return;
afterInput(function(){if(!event.defaultPrevented)reader('escape')},0)
},true);
var finger;
var panDirection;
window.addEventListener('touchstart',function(event){
  panDirection=undefined;
  if(event.isTrusted)finger=event.touches.length===1?event.touches[0]:null;
},{passive:true,capture:true});
window.addEventListener('touchmove',function(event){
  if(!event.isTrusted)return;
  var previous=finger;
  finger=event.touches.length===1?event.touches[0]:null;
  if(!finger||!previous||previous.identifier!==finger.identifier)return;
  var delta=previous.clientY-finger.clientY;
  if(Math.abs(delta)>Math.abs(previous.clientX-finger.clientX)){
    if(!panDirection)panDirection=delta>0?'pan-down':'pan-up';
    scrollInput(event,delta,true);
  }
},{passive:true,capture:true});
${mcpAppDocumentClickScript(proof)}
var marker=${JSON.stringify(marker)};
customElements.define(marker,class extends HTMLElement {
  connectedCallback(){
    var root=this.getRootNode();
    if(root instanceof ShadowRoot)observeRoot(root);
    this.remove();
  }
});
// HTML parsers create declarative roots without calling attachShadow.
var markTemplates=(${markClosedTemplates.toString()});
function parsesText(node){
  return node instanceof HTMLElement&&/^(textarea|title|style|script|xmp|iframe|noembed|noframes|plaintext|noscript)$/.test(node.localName);
}
function wrapParser(owner,name){
  var parse=owner[name];
  if(!parse)return;
  owner[name]=function(html){
    if(typeof html==='string'&&!parsesText(this))arguments[0]=markTemplates(html,marker);
    return parse.apply(this,arguments);
  };
}
wrapParser(Element.prototype,'setHTMLUnsafe');
wrapParser(ShadowRoot.prototype,'setHTMLUnsafe');
wrapParser(Document,'parseHTMLUnsafe');
document.currentScript.remove();
function stop(){if(!live)return;live=false;post({closed:true});close();}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
var dispatch=window.dispatchEvent.bind(window),HostMessage=MessageEvent;
port.onmessage=function(event){
  var data=event.data;
  if(!live||!data)return;
  confirmed=false;checkDocument(check);
  if(!confirmed){stop();return;}
  if("alive" in data)post({alive:data.alive,gesture:gesture,at:timeOrigin+gestureAt});
  else{
    var theme=data.message&&(data.message.params&&data.message.params.theme||data.message.result&&data.message.result.hostContext&&data.message.result.hostContext.theme);
    if(theme==="light"||theme==="dark")document.documentElement.style.colorScheme=theme;
    if(typeof data.delivery==="number")sendToHost({delivery:data.delivery,proof:${JSON.stringify(proof)}},"*");
    dispatch(new HostMessage("message",{data:data.message,origin:data.origin,source:host}));
    if(live&&typeof data.delivery==="number")post({delivered:data.delivery});
  }
};
host.postMessage({orca:${JSON.stringify(MCP_APP_DOCUMENT_HANDSHAKE)},proof:${JSON.stringify(proof)}},"*",[channel.port2]);
})();</script>`
}

// Declarative roots bypass attachShadow. Locate real templates in an inert parse so that
// marker elements never rewrite script text, comments or the app's original serialization.
function markClosedTemplates(html: string, marker: string): string {
  if (!/shadowrootmode/i.test(html) || typeof document === 'undefined') {
    return html
  }
  const fragment = document.createElement('template')
  fragment.innerHTML = html.replace(
    /<template(?=[\t\n\f\r />])/gi,
    (tag: string, start: number) => `${tag} data-${marker}=${start + tag.length} `
  )
  const pending = [fragment.content]
  const offsets: number[] = []
  for (let root = pending.pop(); root; root = pending.pop()) {
    for (const template of root.querySelectorAll('template')) {
      if (!template.content) {
        continue
      }
      const start = template.getAttribute(`data-${marker}`)
      if (
        (template.parentElement || root === fragment.content) &&
        start !== null &&
        template.getAttribute('shadowrootmode')?.toLowerCase() === 'closed'
      ) {
        // Only a quote at the start of an attribute value opens a quoted string.
        const token = /=[\t\n\f\r ]*(?:"[^"]*"|'[^']*'|[^\t\n\f\r >]*)|>/g
        token.lastIndex = Number(start)
        let match
        while ((match = token.exec(html))) {
          if (match[0] === '>') {
            offsets.push(token.lastIndex)
            break
          }
        }
      }
      pending.push(template.content)
    }
  }
  if (!offsets.length) {
    return html
  }
  let from = 0
  const chunks: string[] = []
  for (const offset of offsets.sort((a, b) => a - b)) {
    chunks.push(html.slice(from, offset), `<${marker}></${marker}>`)
    from = offset
  }
  return chunks.join('') + html.slice(from)
}

export function buildMcpAppDocument(input: {
  html: string
  csp: McpAppCsp | undefined
  colorScheme: 'light' | 'dark'
  /** Random per document; a stranger document can't name it in its handshake. */
  proof: string
}): string {
  const marker = `orca-shadow-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`
  const html = markClosedTemplates(input.html, marker)
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(mcpAppContentSecurityPolicy(input.csp))}">`,
    // A meta tag, unlike an inline style, survives the app's own <html style>.
    `<meta name="color-scheme" content="${input.colorScheme}">`,
    bootstrapScript(input.proof, marker)
  ].join('')
  // Ours leads: any character the app puts first, even a no-break space, would start the body and
  // move the policy out of the head, where the browser ignores it. Only the parser's whitespace
  // may precede the app's own doctype, which ours replaces.
  const doctype = /^\uFEFF?[\t\n\f\r ]*<!doctype[^>]*>/i.exec(html)
  return `<!doctype html>${head}${doctype ? html.slice(doctype[0].length) : html}`
}
