// Both the UI and external callers use the owning experiment's normal operations.
export function mountSurfaceViewPair({parent, document, canvas, invoke, read, setupLink, onFrame, observationState}) {
  const box=document.createElement('fieldset'), legend=document.createElement('legend');
  legend.textContent='Compare viewing directions'; box.append(legend); parent.append(box);
  const button=(label,action)=>{
    const b=document.createElement('button'); b.type='button'; b.textContent=label;
    b.addEventListener('click',action); box.append(b); return b;
  };
  let armed=false, observed=null, disposed=false, lastState='';
  const hint=document.createElement('p');
  hint.setAttribute('role','status');
  const marker=document.createElement('span');
  marker.dataset.surfaceViewPairMarker='';marker.setAttribute('aria-hidden','true');marker.hidden=true;
  marker.style.cssText='position:fixed;z-index:12;pointer-events:none;width:16px;height:16px;border:1px solid #ffdc93;border-radius:50%;box-shadow:0 0 0 1px #18181899;transform:translate(-50%,-50%)';
  document.body.append(marker);
  const arm=button('Pick a point',()=>setArmed(!armed));
  const change=(name,args)=>Promise.resolve().then(()=>invoke(name,args)).then(result=>{
    if (!disposed) sync(result);
  }).catch(e=>{if(!disposed)hint.textContent=e.message;});
  const a=button('View A',()=>change('showViewPair',{side:'A'}));
  const b=button('View B',()=>change('showViewPair',{side:'B'}));
  const row=document.createElement('label'),input=document.createElement('input');
  input.type='number';input.step='any';input.value='30';input.className='transform-input';
  input.setAttribute('aria-label','Turn around local X (degrees)');
  row.append('Turn around local X (°) ',input);box.append(row);
  input.onchange=()=>{if(read())change('showViewPair',{side:'B',degrees:input.valueAsNumber});};
  const link=document.createElement('a');link.textContent='Link to this comparison';box.append(hint,link);
  const oldCursor=canvas.style.cursor;
  function setArmed(value) {
    armed=value;canvas.style.cursor=value?'crosshair':oldCursor;arm.textContent=value?'Cancel pick':'Pick a point';
    if(value)hint.textContent='Click the feature you want to compare. Escape cancels.';
    else sync(observed);
  }
  function pointer(event) {
    if(!armed || event.button!==0 || !event.composedPath().includes(canvas))return;
    event.preventDefault();event.stopImmediatePropagation();
    const r=canvas.getBoundingClientRect();setArmed(false);
    change('pickViewPair',{ndc:[2*(event.clientX-r.left)/r.width-1,1-2*(event.clientY-r.top)/r.height],degrees:input.valueAsNumber});
  }
  const key=e=>{if(armed && e.key==='Escape')setArmed(false);};
  function sync(result) {
    const pair=read();
    lastState='';observed=pair ? result : null;
    a.disabled=b.disabled=!pair;link.hidden=!pair;
    if(pair){input.value=String(pair.degrees); link.href=setupLink(pair);link.onpointerdown=link.onfocus=()=>{link.href=setupLink(read());};}
    if(!armed)hint.textContent=observed
      ? 'View '+observed.side+' · ray X '+observed.rayX.toFixed(4)+' · '+(observed.visible?'point visible':'point occluded or clipped')
      : 'Pick a feature to center it in two views with the same local ray X.';
    marker.hidden=true;
  }
  document.addEventListener('pointerdown',pointer,true);document.addEventListener('keydown',key,true);
  // Hide the centered indicator during free navigation. The saved poses remain available.
  const stop=onFrame(()=>{
    if(!observed || !box.getClientRects().length){marker.hidden=true;return;}
    const state=observationState();
    if(state==='empty'){sync(null);return;}
    if(!armed && state!==lastState){
      if(state==='free')hint.textContent='Free view · use A or B to return to the picked point.';
      else if(state==='hidden')hint.textContent='Specimen hidden.';
      else if(state==='moved')hint.textContent='Specimen changed · recall A or B to check the point.';
      else hint.textContent='View '+observed.side+' · ray X '+observed.rayX.toFixed(4)+' · '+(observed.visible?'point visible':'point occluded or clipped');
      lastState=state;
    }
    marker.hidden=state!=='fixed' || !observed.visible;
    if(!marker.hidden){const r=canvas.getBoundingClientRect();marker.style.left=r.left+r.width/2+'px';marker.style.top=r.top+r.height/2+'px';}
  });
  sync(null);
  return {sync,dispose(){disposed=true;stop();canvas.style.cursor=oldCursor;marker.remove();document.removeEventListener('pointerdown',pointer,true);document.removeEventListener('keydown',key,true);}};
}
