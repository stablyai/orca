/** Runs in the isolated document bootstrap, sharing its host and timer bindings. */
export function mcpAppDocumentClickScript(proof: string): string {
  return `// Bracket synchronous handlers and their zero-delay timers separately on the app's postMessage FIFO.
var sendToHost=host.postMessage.bind(host), click=0, gesture=0, gestureAt=0;
var timeOrigin=performance.timeOrigin;
function expireGesture(event){
  if(!event.isTrusted||!gesture||(event.type==='blur'&&event.target!==window))return;
  gesture=0;
  if(live)sendToHost({anchor:click,phase:'expire',proof:${JSON.stringify(proof)}},"*");
}
['pointerdown','keydown','blur'].forEach(function(type){
  window.addEventListener(type,expireGesture,true);
});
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
var fallbackBase=document.baseURI;
function localFragment(link,href){
  if(href===null)return true;
  if(href.trimStart().startsWith('#')&&link.baseURI===fallbackBase)return true;
  try{
    var resolved=new URL(href,link.baseURI);
    return resolved.href.includes('#')&&resolved.href.split('#')[0]===location.href.split('#')[0];
  }catch(e){return false;}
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
    if(localFragment(link,href))restore();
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
// Resolve the inner target before an outer capture listener can stop propagation.
function innerTargets(event,path){
  var targets=[], host=path[0], root;
  while((root=closedRoots.get(host))){
    var node=event.type==='click'&&event.detail===0?root.activeElement:root.elementFromPoint(event.clientX,event.clientY);
    if(!node||node.getRootNode()!==root)break;
    host=node;
    var branch=[];
    for(;node&&node!==root;node=node.parentNode)branch.push(node);
    targets=branch.concat(targets);
  }
  return targets.concat(path);
}
// Input may interrupt two consecutive timers. Restore the scheduling click at callback entry.
var timerClick, applyTimer=Reflect.apply;
window.setTimeout=new Proxy(window.setTimeout,{
  apply:function(schedule,receiver,args){
    var callback=args[0], delay=args[1], owner=timerClick;
    if(owner&&capturing&&capturing.eventPhase&&typeof callback==='function'){
      // Web IDL converts the delay to a signed long before negative delays become zero.
      var timeout=+delay|0;
      if(args.length>1)args[1]=timeout;
      if(timeout<=0){
        args[0]=function(){
          owner('resume');
          return applyTimer(callback,this,arguments);
        };
      }
    }
    return applyTimer(schedule,receiver,args);
  }
});
var pressed,released;
function onPointer(event){
  if(!event.isTrusted||!event.isPrimary)return;
  var path=event.composedPath(), node=innerTargets(event,path)[0];
  if(node===path[0]||event.type==='gotpointercapture'&&event.pointerType==='mouse'){
    pressed=released=null;
    return;
  }
  if(event.type==='gotpointercapture')return;
  if(event.type==='pointerdown'){
    pressed={id:event.pointerId,node:node};
    released=null;
  }else if(event.type==='pointerup'&&pressed&&pressed.id===event.pointerId&&node===pressed.node){
    released=node;
  }else{
    pressed=released=null;
  }
}
['pointerdown','pointerup','pointercancel','gotpointercapture'].forEach(function(type){
  listen.call(window,type,onPointer,{capture:true,passive:true});
});
function clickTargets(event,path){
  var targets=innerTargets(event,path);
  if(event.detail&&targets[0]!==path[0]&&(targets[0]!==released||
      event.pointerId!=null&&event.pointerId!==pressed.id))return path;
  return targets;
}
function shadowClick(event){
  var enter=inside.get(event);
  if(enter)enter(this);
}
listen.call(window,'click',function(event){
  if(!event.isTrusted)return;
  var id=++click, link, path, steps, image, coordinates, url=null;
  function mark(phase){if(live)sendToHost({anchor:id,phase:phase,url:url,proof:${JSON.stringify(proof)}},"*");}
  gesture=id;
  gestureAt=event.timeStamp;
  mark('start');
  var scope=new AbortController(), observer, blocked=false;
  function sample(){
    if(!event.eventPhase)return;
    url=null;
    var href=hrefOf(link);
    if(link.hasAttribute('download')||!href||!href.trim()||localFragment(link,href))return;
    try{
      var target=new URL(href,link.baseURI);
      if(target.protocol==='http:'||target.protocol==='https:'){
        url=target.href;
        if(image&&image.isMap&&!image.useMap)url+=coordinates;
      }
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
    if(!event.defaultPrevented&&!localFragment(link,href)){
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
    var targets=clickTargets(event,path);
    link=targets.find(function(node){return node.matches&&node.matches('a,area');});
    if(!link)return;
    image=targets[0] instanceof HTMLImageElement?targets[0]:null;
    if(image){
      var rect=image.getBoundingClientRect();
      var x=event.detail?Math.max(0,Math.round((event.clientX-rect.left)*(rect.width?image.offsetWidth/rect.width:1)-image.clientLeft)):0;
      var y=event.detail?Math.max(0,Math.round((event.clientY-rect.top)*(rect.height?image.offsetHeight/rect.height:1)-image.clientTop)):0;
      coordinates='?'+x+','+y;
    }
    var control=targets.slice(0,targets.indexOf(link)).some(function(node){
      if(!node.matches)return false;
      if(node.matches('details > summary')&&node.parentNode.querySelector(':scope > summary')===node)return true;
      return node.matches('input,select,textarea,button')||node.matches('label')&&node.control;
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
  pressed=released=null;
  capturing=event;
  timerClick=mark;
  afterInput(function(){
    scope.abort();
    first.delete(event);
    inside.delete(event);
    stopped.delete(event);
    if(capturing===event)capturing=timerClick=null;
    if(observer)observer.disconnect();
    if(event.defaultPrevented&&!blocked)url=null;
    mark('pause');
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
