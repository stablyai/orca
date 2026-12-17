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
var listen=window.addEventListener, first=new WeakMap(), inside=new WeakMap(), capturing;
function shadowClick(event){
  var enter=inside.get(event);
  if(enter)enter(this);
}
listen.call(window,'click',function(event){
  if(!event.isTrusted)return;
  var id=++click, link, path, steps, url=null;
  function mark(phase){if(live)sendToHost({anchor:id,phase:phase,url:url,proof:${JSON.stringify(proof)}},"*");}
  mark('start');
  var scope=new AbortController(), observer, blocked=false;
  function sample(){
    if(!event.eventPhase)return;
    url=null;
    var href=hrefOf(link);
    if(link.hasAttribute('download')||!href||!href.trim()||href.trimStart().startsWith('#'))return;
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
  function enter(root){
    if(observer)observer.disconnect();
    scope.abort();
    scope=new AbortController();
    stopped.delete(event);
    first.delete(event);
    url=null;
    path=event.composedPath();
    link=path.find(function(node){return node.matches&&node.matches('a')&&hrefOf(node)!==null;});
    if(!link)return;
    var control=path.slice(0,path.indexOf(link)).some(function(node){
      return node.matches&&(node.matches('input,select,textarea,button')||node.matches('label')&&node.control);
    });
    if(control){guardStopped(link);return;}
    sample();
    observer=new MutationObserver(sample);
    observer.observe(link,{attributes:true});
    stopped.set(event,function(){sample();if(!event.defaultPrevented)guardStopped(link);});
    steps=path.slice(0,-1).reverse().concat(path);
    var start=root?steps.indexOf(root)+1:0;
    first.set(event,function(){follow(start);});
  }
  inside.set(event,enter);
  enter();
  capturing=event;
  afterInput(function(){
    scope.abort();
    first.delete(event);
    inside.delete(event);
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
function watchCapture(target){
  function arm(){
    target.removeEventListener('click',afterCapture,true);
    listen.call(target,'click',afterCapture,true);
  }
  arm();
  target.addEventListener=function(type){
    listen.apply(this,arguments);
    if(type!=='click'||this&&this!==target)return;
    if(capturing&&capturing.currentTarget===target)afterInput(arm,0);
    else arm();
  };
}
watchCapture(window);
`
}
