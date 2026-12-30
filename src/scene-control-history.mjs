import { beginContinuousPointer } from './continuous-pointer.mjs';
const valueKeys = new Set(['ArrowDown','ArrowLeft','ArrowRight','ArrowUp','End','Home','PageDown','PageUp',' ']);

/** Existing control handlers own live updates; the shared session owns their gesture. */
export function installSceneControlHistory({controls, edits, id, label='Edit control', onError=()=>{}}) {
  let owner=null,ownedId=null;
  const listeners=[];
  const active=()=>owner && edits.state().active?.id===ownedId;
  const add=(control,type,listener,options)=>{
    control.addEventListener(type,listener,options);
    listeners.push(()=>control.removeEventListener(type,listener,options));
  };
  function cancel() {
    if (!active()) {owner=null;return false;}
    owner=null;
    try {return edits.cancel();} catch(error){onError(error);return false;}
  }
  function commit() {
    if (!active()) {owner=null;return false;}
    owner=null;
    try {return edits.commit();} catch(error){edits.cancel();onError(error);return false;}
  }
  function capture(event) {
    if(active() && owner!==event.currentTarget) commit();
    if(active()) return true;
    try {ownedId=typeof id==='function'?id():id;edits.begin(ownedId,label);owner=event.currentTarget;return true;}
    catch(error){event.preventDefault?.();onError(error);return false;}
  }
  for(const control of controls) {
    add(control,'pointerdown',event=>{if(event.button===undefined||event.button===0) capture(event);},true);
    add(control,'focusin',capture,true);
    add(control,'beforeinput',capture,true);
    add(control,'keydown',event=>{
      if(event.key==='Escape'){if(owner===event.currentTarget){event.preventDefault();cancel();}return;}
      if(event.key==='Enter'){commit();control.blur?.();return;}
      if(valueKeys.has(event.key))capture(event);
    },true);
    add(control,'change',event=>{if(owner===event.currentTarget)commit();});
    add(control,'blur',event=>{if(owner===event.currentTarget)commit();});
    add(control,'pointercancel',event=>{if(owner===event.currentTarget)cancel();});
    add(control,'keyup',event=>{if(owner===event.currentTarget&&valueKeys.has(event.key)&&control.type==='range')commit();});
  }
  return {commit,cancel,state:()=>({pending:!!active(),id:active()?ownedId:null}),dispose(){cancel();listeners.splice(0).forEach(remove=>remove());}};
}

// Three significant figures by default; a field that declares decimals (a
// position in metres, an angle in degrees) keeps that many instead, so large
// values keep their integer digits and small ones keep their resolution.
export function formatAuthoringNumber(value, decimals) {
  const number=Number(value);
  if(value==='' || !Number.isFinite(number))return String(value);
  const places=decimals===undefined || decimals===null || decimals==='' ? null : Number(decimals);
  const shown=places===null ? Number(number.toPrecision(3)) : Number(number.toFixed(places));
  return String(shown===0 ? 0 : shown);
}

export function authoringRangeFraction(value,min,max) {
  const finite=number=>number!==undefined && number!==null && number!=='' && Number.isFinite(Number(number));
  if(!finite(value) || !finite(min) || !finite(max) || Number(max)<=Number(min))return null;
  return Math.max(0,Math.min(1,(Number(value)-Number(min))/(Number(max)-Number(min))));
}

// Formatting is an overlay: the actual input value, editing and saved precision
// remain untouched. Observe native value assignment so undo/selection refreshes
// the presentation without another model or polling loop.
function installNumberPresentation(input) {
  const doc=input.ownerDocument;
  const descriptor=doc?.defaultView?.HTMLInputElement && Object.getOwnPropertyDescriptor(doc.defaultView.HTMLInputElement.prototype,'value');
  if(!descriptor || !input.parentNode)return;
  const wrapper=doc.createElement('span');wrapper.className='authoring-number-wrap';
  const fill=doc.createElement('span');fill.className='authoring-number-fill';fill.setAttribute('aria-hidden','true');
  const display=doc.createElement('span');display.className='authoring-number-display';display.setAttribute('aria-hidden','true');
  input.before(wrapper);wrapper.append(input,fill,display);
  let shownText,shownFraction;
  const update=()=>{
    const value=descriptor.get.call(input),text=formatAuthoringNumber(value, input.dataset?.displayDecimals);
    const fraction=input.disabled?null:authoringRangeFraction(value,input.min,input.max);
    if(text!==shownText){display.textContent=text;shownText=text;}
    if(fraction!==shownFraction){
      wrapper.classList.toggle('has-range',fraction!==null);
      wrapper.style.setProperty('--authoring-range-fraction',fraction??0);
      shownFraction=fraction;
    }
  };
  Object.defineProperty(input,'value',{configurable:true,get(){return descriptor.get.call(this);},set(value){descriptor.set.call(this,value);update();}});
  // Radius and other dependent ranges can change without changing their value.
  // Attribute observation catches both native property setters and setAttribute.
  new doc.defaultView.MutationObserver(update).observe(input,{attributes:true,attributeFilter:['min','max','disabled']});
  input.addEventListener('input',update);input.addEventListener('change',update);update();
}

/** One field: relative dragging while idle, ordinary text editing after a click. */
export function installRelativeNumberDrag({grip,input,step,snap=null,onStart=()=>{},onEnd=()=>{}}) {
  let gesture=null, suppressClick=false, disposed=false;
  const doc=input.ownerDocument || document;
  const targets=[...new Set([grip,input].filter(Boolean))];
  input.readOnly=true;
  input.classList?.add('authoring-number');
  installNumberPresentation(input);
  input.title='Drag to adjust · Click to type · Shift for fine · Esc to cancel';
  // Typing starts from the value at float precision (seven significant
  // digits), not its binary noise; untouched, the stored value is unchanged.
  const beginTyping=()=>{
    input.readOnly=false;
    const number=Number(input.value);
    if(input.value!=='' && Number.isFinite(number)){const tidy=String(Number(number.toPrecision(7)));if(tidy!==input.value)input.value=tidy;}
  };
  input.addEventListener('focus',()=>{if(!gesture)beginTyping();}); // Tab preserves normal keyboard editing.
  input.addEventListener('blur',()=>{if(gesture)finish(true);input.readOnly=true;});
  function releaseGesture() {
    if(!gesture)return null;
    const ended=gesture;gesture=null;ended.continuous?.stop();
    if(ended.target.hasPointerCapture?.(ended.pointerId))ended.target.releasePointerCapture(ended.pointerId);
    input.classList?.remove('scrubbing');
    input.removeAttribute?.('data-number-drag-active');
    return ended;
  }
  function finish(cancel=false) {
    const ended=releaseGesture();if(!ended)return;
    if(cancel) {input.dispatchEvent(new Event('pointercancel'));suppressClick=true;}
    else if(ended.moved) {input.dispatchEvent(new Event('change',{bubbles:true}));suppressClick=true;input.readOnly=true;input.blur?.();}
    else {beginTyping();input.focus?.();input.select?.();}
    onEnd();
  }
  function adjust(event,lockedDelta) {
    if(!gesture)return;
    gesture.moved=true;
    // Measure captured runs from a fixed point. Pointer lock already gives
    // deltas, so never add them back onto a fractional screen coordinate.
    const speed=event.shiftKey?1:10;
    if(lockedDelta===undefined){
      if(speed!==gesture.speed){
        gesture.offset=gesture.travel;
        gesture.x=gesture.lastX;
        gesture.speed=speed;
      }
      gesture.lastX=event.clientX;
      gesture.travel=gesture.offset+(event.clientX-gesture.x)*speed;
    }else gesture.travel+=lockedDelta*speed;
    // Shift can cancel travel across runs. Remove only roundoff at the
    // precision of the pointer coordinates, before applying the field rate.
    gesture.extent=Math.max(gesture.extent,Math.abs(gesture.lastX)*speed,Math.abs(gesture.travel));
    if(Math.abs(gesture.travel)<=Number.EPSILON*gesture.extent)gesture.travel=0;
    const travel=gesture.travel;
    let value=gesture.origin+travel*gesture.rate/10;
    const clamp=v=>Math.max(gesture.min??-Infinity,Math.min(gesture.max??Infinity,v));
    if(value!==clamp(value)){
      // Discard only overshoot, so reversing from a limit moves immediately.
      gesture.origin=value=clamp(value);
      gesture.x=gesture.lastX;
      gesture.offset=gesture.travel=gesture.extent=0;
    }
    const atLimit=value===gesture.min||value===gesture.max;
    if(snap)value=clamp(snap(value));
    else if(step>=1&&!atLimit&&travel!==0)value=clamp(Math.round(value));
    input.classList?.add('scrubbing');input.value=String(value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  const mouseup=event=>{if(gesture?.continuous?.locked && event.button===0)finish();};
  doc.addEventListener('mouseup',mouseup);
  for(const target of targets) {
    target.style.cursor='ew-resize';target.style.touchAction='none';
    target.addEventListener('click',event=>{
      if(suppressClick){event.preventDefault();suppressClick=false;return;}
      if(target!==input){event.preventDefault();input.readOnly=false;input.focus?.();input.select?.();}
    });
    target.addEventListener('pointerdown',event=>{
      if(disposed || event.button!==0 || gesture || input.disabled)return;
      if(target===input && doc.activeElement===input && !input.readOnly)return;
      event.preventDefault();onStart();suppressClick=false;
      input.dispatchEvent(new Event('focusin'));
      const bound=value=>value!==undefined&&value!==''&&Number.isFinite(Number(value))?Number(value):null;
      const min=bound(input.min),max=bound(input.max);
      // A finite interval has one consistent travel distance, independent of
      // the source's keyboard step. Unbounded fields retain their unit scale.
      const rate=min!==null&&max!==null&&max>min?(max-min)/300:step;
      gesture={target,x:event.clientX,lastX:event.clientX,origin:Number(input.value),startValue:Number(input.value),speed:10,offset:0,travel:0,extent:0,min,max,rate,pointerId:event.pointerId,moved:false};
      target.setPointerCapture(event.pointerId);
      input.setAttribute?.('data-number-drag-active','');
      gesture.continuous=beginContinuousPointer(target,{x:event.clientX,y:event.clientY},{move:({dx,event})=>adjust(event,dx),lost:()=>finish(true),unavailable:()=>{input.title='Continuous pointer unavailable · Drag to adjust · Click to type';}});
    });
    target.addEventListener('pointermove',event=>{
      if(!gesture || gesture.continuous?.locked || gesture.target!==target || (event.pointerId!==undefined && event.pointerId!==gesture.pointerId))return;
      if(!gesture.moved && Math.abs(event.clientX-gesture.x)<3)return;
      adjust(event);
      gesture?.continuous.request({x:event.clientX,y:event.clientY});
    });
    target.addEventListener('pointerup',()=>{if(gesture?.target===target)finish();});
    target.addEventListener('pointercancel',()=>{if(gesture?.target===target)finish(true);});
    target.addEventListener('lostpointercapture',()=>{if(gesture?.target===target && !gesture.continuous?.locked)finish(true);});
  }
  const blur=()=>finish(true);
  const keydown=event=>{if(!gesture && doc.activeElement===input && event.key==='Escape'){event.preventDefault();input.dispatchEvent(new Event('pointercancel'));input.blur?.();return;}if(gesture&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();finish(true);}};
  const win=doc.defaultView||window;
  win.addEventListener('blur',blur);doc.addEventListener('keydown',keydown,true);
  // The transaction owner can finish via Escape/Enter/selection before our
  // document listener runs. Release pointer ownership without emitting a second
  // transaction-ending event back into that owner.
  return {
    get atStart(){return !!gesture && input.valueAsNumber===gesture.startValue;},
    stop(){if(releaseGesture()){suppressClick=true;input.readOnly=true;onEnd();}},
    dispose(){if(disposed)return;disposed=true;finish(true);doc.removeEventListener('mouseup',mouseup);doc.removeEventListener('keydown',keydown,{capture:true});win.removeEventListener('blur',blur);},
  };
}
