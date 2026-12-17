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
function bootstrapScript(proof: string, declarativeShadow: boolean): string {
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
function canChainScroll(event,delta) {
  var path = event.composedPath()
  for (var i = 0; i < path.length; i++) {
    var node = path[i]
    if (node.nodeType !== 1) continue
    var style = window.getComputedStyle(node), overflow = style.overflowY
    if (node !== document.scrollingElement && overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue
    if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return false
    if (overflow === 'hidden' || overflow === 'clip') continue
    var remaining = node.scrollHeight - node.clientHeight
    var reversed = (style.display === 'flex' || style.display === 'inline-flex') && style.flexDirection === 'column-reverse'
    var offset = node.scrollTop + (reversed ? remaining : 0)
    if (remaining > 0 && (delta < 0 ? offset > 0 : offset < remaining)) return false
  }
  return true
}
// Closed roots hide nested scrollers from the window's event path.
var closedRoots=new WeakSet(), attach=Element.prototype.attachShadow;
Element.prototype.attachShadow=function(options){
  var root=attach.call(this,options);
  if(root.mode==='closed')closedRoots.add(this);
  return root;
};
function reader(value,at,touch,edge){if(live)post({reader:value,at:at,touch:touch,edge:edge,proof:${JSON.stringify(proof)}})}
function scrollInput(event,delta,touch){
  if(!delta)return;
  if(touch){
    // As in the transcript, a vertical drag takes over a jump even inside a nested scroller.
    if(event.composedPath().some(function(node){
      return node.nodeType===1&&!/(auto|manipulation|pan-y|pan-up|pan-down)/.test(window.getComputedStyle(node).touchAction);
    }))return;
  }else if(!canChainScroll(event,delta))return;
  var at=performance.timeOrigin+event.timeStamp;
  // Declarative roots bypass attachShadow. Require actual movement when the target may conceal one.
  var target=event.composedPath()[0];
  var mayHost=${declarativeShadow}&&target instanceof HTMLElement&&!target.shadowRoot&&
    (target.localName.includes('-')||target.matches('article,aside,blockquote,body,div,footer,h1,h2,h3,h4,h5,h6,header,main,nav,p,section,span'));
  var edge=!closedRoots.has(target)&&!mayHost;
  afterInput(function(){if(!event.defaultPrevented)reader(delta,at,touch,edge)},0);
}
window.addEventListener('wheel',function(event){
  if(event.isTrusted&&!event.ctrlKey)scrollInput(event,event.deltaY,false);
},{passive:true});
window.addEventListener('keydown',function(event){
if(!event.isTrusted||event.key!=='Escape'||event.isComposing)return;
afterInput(function(){if(!event.defaultPrevented)reader('escape')},0)
});
var finger;
window.addEventListener('touchstart',function(event){
  if(event.isTrusted)finger=event.touches.length===1?event.touches[0]:null;
},{passive:true,capture:true});
window.addEventListener('touchmove',function(event){
  if(!event.isTrusted)return;
  var previous=finger;
  finger=event.touches.length===1?event.touches[0]:null;
  if(!finger||!previous||previous.identifier!==finger.identifier)return;
  var delta=previous.clientY-finger.clientY;
  if(Math.abs(delta)>Math.abs(previous.clientX-finger.clientX))scrollInput(event,delta,true);
},{passive:true});
// Bracket synchronous handlers and their zero-delay timers separately on the app's postMessage FIFO.
var sendToHost=host.postMessage.bind(host), click=0;
// Immediate stops skip the last listener. Sandbox only that activation after
// the handler returns, leaving the browser's cancellation flag to the app.
var stopped=new WeakMap(), guards=new WeakMap();
function stoppedEarly(event,immediate){
  if(immediate||event.currentTarget===window&&event.eventPhase===Event.CAPTURING_PHASE){
    var finish=stopped.get(event);
    if(finish)queueMicrotask(finish);
  }
}
var stopNow=Event.prototype.stopImmediatePropagation, stopPath=Event.prototype.stopPropagation;
Event.prototype.stopImmediatePropagation=function(){stopNow.call(this);stoppedEarly(this,true);};
Event.prototype.stopPropagation=function(){stopPath.call(this);stoppedEarly(this,false);};
var bubble=Object.getOwnPropertyDescriptor(Event.prototype,'cancelBubble');
Object.defineProperty(Event.prototype,'cancelBubble',{...bubble,set:function(value){
  bubble.set.call(this,value);
  if(value)stoppedEarly(this,false);
}});
function guardStopped(link){
  if(guards.has(link))return;
  var target=link.getAttribute('target'), guarded=false;
  var observer=new MutationObserver(function(records){
    if(records.some(function(r){return r.attributeName==='target'})){
      target=link.getAttribute('target');
      guarded=false;
    }
    update();
  });
  function restore(){
    if(!guarded)return;
    if(target===null)link.removeAttribute('target');else link.setAttribute('target',target);
    guarded=false;
  }
  function update(){
    observer.disconnect();
    var href=link.getAttribute('href');
    if(href===null||href.trimStart().startsWith('#'))restore();
    else if(!guarded&&target!=='_blank'){
      link.setAttribute('target','_blank');
      guarded=true;
    }
    observer.observe(link,{attributes:true,attributeFilter:['href','target']});
  }
  guards.set(link,observer);
  update();
  afterInput(function(){observer.disconnect();guards.delete(link);restore();},0);
}
window.addEventListener('click',function(event){
  if(!event.isTrusted)return;
  var id=++click, path=event.composedPath();
  var link=path.find(function(node){return node.matches&&node.matches('a[href]');});
  if(link&&path.slice(0,path.indexOf(link)).some(function(node){
    return node.matches&&node.matches('label,input,select,textarea,button');
  }))link=null;
  var download=link&&link.hasAttribute('download'), url=null;
  function mark(phase){if(live)sendToHost({anchor:id,phase:phase,url:url,proof:${JSON.stringify(proof)}},"*");}
  mark('start');
  var scope=new AbortController(), observer, blocked=false;
  function sample(){
    if(!event.eventPhase)return;
    url=null;
    var href=link.getAttribute('href');
    if(download||link.hasAttribute('download')||!href||!href.trim()||href.trimStart().startsWith('#'))return;
    try{
      var target=new URL(href,link.baseURI);
      if(target.protocol==='http:'||target.protocol==='https:')url=target.href;
    }catch(e){}
  }
  function intercept(e){
    if(e!==event)return;
    if(!e.cancelBubble&&e.currentTarget!==window){
      // Register after listeners added by earlier targets during this click.
      if(e.currentTarget===document&&e.eventPhase===Event.BUBBLING_PHASE){
        window.addEventListener('click',intercept,{signal:scope.signal});
      }
      return;
    }
    sample();
    var href=link.getAttribute('href');
    if(!e.defaultPrevented&&href!==null&&!href.trimStart().startsWith('#')){
      e.preventDefault();
      blocked=e.defaultPrevented;
    }
  }
  if(link){
    sample();
    observer=new MutationObserver(sample);
    observer.observe(link,{attributes:true,attributeFilter:['href','download']});
    stopped.set(event,function(){sample();if(!event.defaultPrevented)guardStopped(link);});
    path.forEach(function(node){
      if(node===window)return;
      node.addEventListener('click',intercept,{capture:true,signal:scope.signal});
      node.addEventListener('click',intercept,{signal:scope.signal});
    });
  }
  afterInput(function(){
    scope.abort();
    stopped.delete(event);
    if(observer)observer.disconnect();
    if(event.defaultPrevented&&!blocked)url=null;
    if(!url){mark('end');return;}
    mark('resume');
    afterInput(function(){mark('end');},0);
  },0);
},true);
document.currentScript.remove();
function stop(){if(!live)return;live=false;post({closed:true});close();}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
var dispatch=window.dispatchEvent.bind(window),HostMessage=MessageEvent;
port.onmessage=function(event){
  var data=event.data;
  if(!live||!data)return;
  confirmed=false;checkDocument(check);
  if(!confirmed){stop();return;}
  if("alive" in data)post({alive:data.alive});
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

function hasClosedTemplate(html: string): boolean {
  if (!/shadowrootmode/i.test(html) || typeof document === 'undefined') {
    return false
  }
  // Inert template contents decode character references without activating scripts or loading resources.
  const fragment = document.createElement('template')
  fragment.innerHTML = html
  const pending = [fragment.content]
  for (let root = pending.pop(); root; root = pending.pop()) {
    for (const template of root.querySelectorAll('template')) {
      if (template.getAttribute('shadowrootmode')?.toLowerCase() === 'closed') {
        return true
      }
      if (template.content) {
        pending.push(template.content)
      }
    }
  }
  return false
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
    bootstrapScript(input.proof, hasClosedTemplate(input.html))
  ].join('')
  // Ours leads: any character the app puts first, even a no-break space, would start the body and
  // move the policy out of the head, where the browser ignores it. Only the parser's whitespace
  // may precede the app's own doctype, which ours replaces.
  const doctype = /^\uFEFF?[\t\n\f\r ]*<!doctype[^>]*>/i.exec(input.html)
  return `<!doctype html>${head}${doctype ? input.html.slice(doctype[0].length) : input.html}`
}
