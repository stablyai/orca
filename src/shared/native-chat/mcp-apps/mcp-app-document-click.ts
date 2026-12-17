/** Runs in the isolated document bootstrap, sharing its host and timer bindings. */
export function mcpAppDocumentClickScript(proof: string): string {
  return `// Bracket synchronous handlers and their zero-delay timers separately on the app's postMessage FIFO.
var sendToHost=host.postMessage.bind(host), click=0;
// Immediate stops skip the last listener. Sandbox only that activation after
// the handler returns, leaving the browser's cancellation flag to the app.
var stopped=new WeakMap(), guards=new WeakMap(), stopNow=Event.prototype.stopImmediatePropagation;
Event.prototype.stopImmediatePropagation=function(){
  stopNow.call(this);
  var finish=stopped.get(this);
  if(finish)queueMicrotask(function(){queueMicrotask(finish);});
};
function hrefOf(link){
  return link.getAttribute('href')??link.getAttributeNS('http://www.w3.org/1999/xlink','href');
}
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
    var href=hrefOf(link);
    if(href===null||href.trimStart().startsWith('#'))restore();
    else if(!guarded&&target!=='_blank'){
      link.setAttribute('target','_blank');
      guarded=true;
    }
    observer.observe(link,{attributes:true});
  }
  guards.set(link,observer);
  update();
  afterInput(function(){observer.disconnect();guards.delete(link);restore();},0);
}
var listen=window.addEventListener, first=new WeakMap(), capturing;
listen.call(window,'click',function(event){
  if(!event.isTrusted)return;
  var id=++click, path=event.composedPath();
  var link=path.find(function(node){return node.matches&&node.matches('a')&&hrefOf(node)!==null;});
  var control=link&&path.slice(0,path.indexOf(link)).find(function(node){
    return node.matches&&node.matches('label,input,select,textarea,button');
  });
  if(control&&(control.control||control.matches('input[type=checkbox],input[type=radio]')))link=null;
  var ignore=control||link&&link.hasAttribute('download'), url=null;
  function mark(phase){if(live)sendToHost({anchor:id,phase:phase,url:url,proof:${JSON.stringify(proof)}},"*");}
  mark('start');
  var scope=new AbortController(), observer, blocked=false;
  function sample(){
    if(!event.eventPhase)return;
    url=null;
    var href=hrefOf(link);
    if(ignore||link.hasAttribute('download')||!href||!href.trim()||href.trimStart().startsWith('#'))return;
    try{
      var target=new URL(href,link.baseURI);
      if(target.protocol==='http:'||target.protocol==='https:')url=target.href;
    }catch(e){}
  }
  // Arm only the next phase so that listeners added earlier in this click run first.
  function follow(index){
    if(!event.cancelBubble&&index<steps.length){
      listen.call(steps[index],'click',function(e){
        if(event===e)follow(index+1);
      },{capture:index<path.length-1,signal:scope.signal});
      return;
    }
    sample();
    var href=hrefOf(link);
    if(!event.defaultPrevented&&href!==null&&!href.trimStart().startsWith('#')){
      event.preventDefault();
      blocked=event.defaultPrevented;
    }
  }
  if(link){
    sample();
    observer=new MutationObserver(sample);
    observer.observe(link,{attributes:true});
    stopped.set(event,function(){sample();if(!event.defaultPrevented)guardStopped(link);});
    var steps=path.slice(0,-1).reverse().concat(path);
    first.set(event,function(){follow(0);});
  }
  capturing=event;
  afterInput(function(){
    scope.abort();
    first.delete(event);
    stopped.delete(event);
    if(capturing===event)capturing=null;
    if(observer)observer.disconnect();
    if(event.defaultPrevented&&!blocked)url=null;
    if(!url){mark('end');return;}
    mark('resume');
    afterInput(function(){mark('end');},0);
  },0);
},true);
// The first phase has no previous target. Keep its tail behind app listeners.
function afterCapture(event){
  var start=first.get(event);
  if(start)start();
}
function armCapture(){
  window.removeEventListener('click',afterCapture,true);
  listen.call(window,'click',afterCapture,true);
}
armCapture();
window.addEventListener=function(type){
  listen.apply(this,arguments);
  if(type!=='click'||this&&this!==window)return;
  if(capturing&&capturing.eventPhase===Event.CAPTURING_PHASE)afterInput(armCapture,0);
  else armCapture();
};
`
}
