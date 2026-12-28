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
var host=window.parent,channel=new MessageChannel(),port=channel.port1,live=true;
var post=port.postMessage.bind(port),close=port.close.bind(port);
var interaction=0,inputOrigin=performance.timeOrigin,inputClock=performance.now.bind(performance);
function noteInteraction(event){
  if(!live||!event.isTrusted||event.repeat)return;
  if(event.type==="keydown"&&["Shift","Control","Alt","Meta","CapsLock"].indexOf(event.key)!==-1)return;
  interaction=inputOrigin+inputClock();
}
["pointerdown","click","keydown"].forEach(function(type){window.addEventListener(type,noteInteraction,true);});
var check=new Event("orca-mcp-app-document-check"),confirmed=false;
var checkDocument=document.dispatchEvent.bind(document);
document.addEventListener(check.type,function(event){if(event===check)confirmed=true;},true);
document.currentScript.remove();
function stop(){if(!live)return;live=false;post({closed:true});close();}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
port.onmessage=function(event){
  var data=event.data;
  if(!live||!data)return;
  confirmed=false;checkDocument(check);
  if(!confirmed){stop();return;}
  if("alive" in data)post({alive:data.alive,interaction:interaction});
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
  /** Runs before the app's own code, after the bootstrap; the atoms frame's destination guard. */
  guard?: string
}): string {
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(mcpAppContentSecurityPolicy(input.csp))}">`,
    // A meta tag, unlike an inline style, survives the app's own <html style>.
    `<meta name="color-scheme" content="${input.colorScheme}">`,
    bootstrapScript(input.proof),
    input.guard ?? ''
  ].join('')
  // Ours leads: any character the app puts first, even a no-break space, would start the body and
  // move the policy out of the head, where the browser ignores it. Only the parser's whitespace
  // may precede the app's own doctype, which ours replaces.
  const doctype = /^\uFEFF?[\t\n\f\r ]*<!doctype[^>]*>/i.exec(input.html)
  return `<!doctype html>${head}${doctype ? input.html.slice(doctype[0].length) : input.html}`
}
