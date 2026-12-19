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
 * document, confirms over it that the document is still alive before the host acts on any message
 * (a page the frame navigated to never gets the port), and reports trusted pointer/key interactions
 * so the host can tell user-initiated retries apart from background polling. `document.open()`
 * clears listeners on the same Document, which the check event catches. WebRTC, which CSP doesn't
 * govern, is gone. Opaque documents throw on cookie reads that analytics expect to return ''.
 * Nothing here stops the app navigating its own frame (an opaque document gets no `navigate`
 * events): on desktop the main process's frame guard blocks it, and on the web client the frame may
 * leave, as any page's can.
 */
function bootstrapScript(proof: string): string {
  return `<script>(function(){
["RTCPeerConnection","webkitRTCPeerConnection"].forEach(function(n){try{Object.defineProperty(window,n,{value:undefined,writable:false,configurable:false});}catch(e){}});
try{void document.cookie;}catch(e){if(e&&e.name==="SecurityError"){Object.defineProperty(document,"cookie",{configurable:true,get:function(){return "";},set:function(){}});}}
var host=window.parent,channel=new MessageChannel(),port=channel.port1,live=true;
var post=port.postMessage.bind(port),close=port.close.bind(port);
var check=new Event("orca-mcp-app-document-check"),confirmed=false;
var checkDocument=document.dispatchEvent.bind(document);
document.addEventListener(check.type,function(event){if(event===check)confirmed=true;},true);
document.currentScript.remove();
function stop(){if(!live)return;live=false;post({closed:true});close();}
function aliveDocument(){confirmed=false;checkDocument(check);if(!confirmed){stop();return false;}return true;}
function noteInteraction(event){if(live&&event.isTrusted&&aliveDocument())post({interaction:true});}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
window.addEventListener("pointerdown",noteInteraction,true);
window.addEventListener("click",noteInteraction,true);
window.addEventListener("keydown",function(event){if(!event.isTrusted||event.repeat||event.key==="Shift"||event.key==="Control"||event.key==="Alt"||event.key==="Meta"||event.key==="Escape"||event.key==="Tab")return;noteInteraction(event);},true);
port.onmessage=function(event){
  var data=event.data;
  if(!live||!data||!aliveDocument())return;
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
