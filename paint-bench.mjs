// Each working panel belongs to its Workbench origin. A named setup gets a
// fresh key. A return points at one record, even after visiting other studies.
const hand='enamel-hand-peel', fit='coating-field-live';
const blue='paint-neural', craquelure='enamel-craquelure';
const titles=new Map([[blue,'Blue enamel'],[craquelure,'Thermal craquelure'],[hand,'Hand peel'],[fit,'Trained enamel']]);
const prefix='kaminos.paint.panel.v1.';
const keyPattern=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
// OrbitControls reconstructs position every frame, even at rest. Ignore
// roundoff in the three camera vectors only. Damage and settings stay exact.
function sameInputs(a,b){
 const equal=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
 if(!a.view?.position||!b.view?.position)return equal(a,b);
 const left={...a.view},right={...b.view};
 for(const name of ['position','up','target']){
  const x=left[name],y=right[name];
  if(!Array.isArray(x)||!Array.isArray(y))continue;
  if(x.length!==y.length||!x.every((v,i)=>Math.abs(v-y[i])<=1e-12*Math.max(1,Math.abs(v),Math.abs(y[i]))))return false;
  delete left[name];delete right[name];
 }
 return equal({...a,view:left},{...b,view:right});
}

export function paintHistory(storage){
 // Only a loaded working copy establishes a write baseline. Refreshing the
 // list must never acknowledge somebody else's later release in another tab.
 const accepted=new Map();
 function get(key){
  const raw=keyPattern.test(key)&&storage.getItem(prefix+key);
  const panel=raw&&JSON.parse(raw);
  if(!panel||panel.key!==key||!titles.has(panel.id)||!panel.inputs)
   throw Error('Panel unavailable here. Open a saved panel in its original browser and revision.');
  return panel;
 }
 function read(key){
  const panel=get(key);
  accepted.set(key,panel);
  return panel;
 }
 function all(){
  const panels=[];
  for(let i=0;i<storage.length;i++){
   const k=storage.key(i);
   if(k?.startsWith(prefix))panels.push(get(k.slice(prefix.length)));
  }
  return panels.sort((a,b)=>b.order-a.order);
 }
 function save(id,inputs,key,baseline=accepted.get(key),{activate=false,fromHand=baseline?.fromHand}={}){
  if(!titles.has(id)||!inputs)throw Error('Missing Paint setup');
  let interrupted=false;
  if(key){
   const stored=get(key);
   if(stored.id!==id)throw Error('Cannot overwrite a different study');
   // Explicitly opening a record takes the bench. Preserving an unchanged
   // camera on exit must not take it back from another tab.
   const unchanged=baseline&&sameInputs(inputs,baseline.inputs);
   if(unchanged&&!activate)return baseline;
   if(baseline&&(baseline.generation!==stored.generation||baseline.order!==stored.order)){
    if(unchanged)return baseline;
    key=undefined; // A real edit to a stale working copy gets its own record.
   }
   if(key&&stored.interrupted){
    // A comparison may still be open elsewhere. Keep its exact release
    // and camera under that key. The first real edit starts a new copy.
    if(!sameInputs(inputs,stored.inputs))key=undefined;
    else{interrupted=true;inputs=stored.inputs;}
   }
  }
  const order=(all()[0]?.order??0)+1;
  const panel={id,key:key??crypto.randomUUID(),generation:crypto.randomUUID(),inputs:structuredClone(inputs),order,time:Date.now()};
  if(interrupted)panel.interrupted=true;
  if(id===fit&&fromHand)panel.fromHand=fromHand;
  storage.setItem(prefix+panel.key,JSON.stringify(panel));
  accepted.set(panel.key,panel);
  return panel;
 }
 function interrupt(panel){
  if(panel.id!==hand)throw Error('Only a hand panel can be interrupted');
  let stored=get(panel.key);
  // Another tab may have advanced the stored copy before this tab left.
  // Retain the release we actually saw without replacing the other one.
  if(!sameInputs(stored.inputs,panel.inputs))stored=save(hand,panel.inputs);
  if(!stored.interrupted){
   stored.interrupted=true;
   storage.setItem(prefix+stored.key,JSON.stringify(stored));
  }
  return stored.key;
 }
 return {read,all,save,interrupt,last:()=>all()[0],hand:()=>all().find(p=>p.id===hand)};
}

// Pinned visit to the scored loop. The branch adds a return link to the
// original renderer. Only a verified home revision may supply that link.
const blueRevision='e4d358908df36456abd110d6610943761e7cce78';
const blueSetup={"finish":"blue","mode":"teacher","azimuth":18,"elevation":39,"view":{"schema":"kaminos.workbench-scene-view.v0","position":[-2.1791687759173444,1.0775922545554915,-1.4572095973318597],"target":[-0.3329290053698105,-0.2757241139523955,-0.02359195984751703],"up":[0.3957448486343076,0.8654210646317815,0.3072985448566309],"fov":36}};
export function blueStudy(source,key){
 if(source?.dirty!==false||!/^[a-f0-9]{40}$/.test(source.commit)||!keyPattern.test(key))
  throw Error('Open a clean revision in the local revision hub before visiting the blue panel.');
 const url=new URL('http://127.0.0.1:8480/@'+blueRevision);
 url.search=new URLSearchParams({workspace:'workbench',notes:'0',experiment:'spray-fit',experiment_inputs:JSON.stringify(blueSetup)});
 url.hash=new URLSearchParams({paint_home:source.commit,paint_panel:key});
 return url.href;
}

export function installPaintBench({root,document,open,controls}){
 const node=document.createElement('section');
 node.className='paint-bench';
 node.innerHTML=`<button type="button" data-paint="resume">Paint <span>Open last panel →</span></button>
  <div data-panels hidden>
   <div class="paint-title"><strong>Paint</strong><span></span></div>
   <button type="button" data-paint="return">← Return to my panel</button>
   <div class="paint-studies"><button type="button" data-paint="peel">Hand peel</button><button type="button" data-paint="compare">Compare fits</button></div>
   <button type="button" data-paint="neural">Blue enamel · four materials</button>
   <button type="button" data-paint="craquelure">Thermal craquelure · 2D GPU</button>
   <button type="button" data-paint="blue" title="Visit the scored-loop teacher here, then return to this panel">Scored blue · teacher <span>↔</span></button>
   <select aria-label="Saved Paint panels"></select>
  </div><div role="status"></div>`;
 root.prepend(node);
 const body=node.querySelector('[data-panels]'),menu=node.querySelector('select');
 const button=name=>node.querySelector('[data-paint="'+name+'"]');
 const status=node.querySelector('[role=status]');
 const page=document.defaultView??window;
 let current=null,key,baseline,history,fromHand,busy=false,departing=false;
 const records=()=>history??=paintHistory(page.localStorage);
 const warn=error=>{status.textContent=error.message||String(error);};
 function returnKey(panels){
  return current?.id===fit?fromHand:panels.find(p=>p.id===hand&&p.key!==key)?.key;
 }
 function show(){
  body.hidden=!current;button('resume').hidden=!!current;
  if(!current)return;
  const panels=records().all();
  node.querySelector('.paint-title span').textContent=current.id===blue?'Blue enamel':current.id===craquelure?'Thermal craquelure':current.id===hand?'Weathered panel':'Separate trained panel';
  const back=returnKey(panels);
  button('return').hidden=!back;
  button('return').textContent=current.id===hand?'← Previous hand panel':'← Return to my panel';
  for(const [name,id] of [['peel',hand],['compare',fit],['neural',blue],['craquelure',craquelure]])button(name).setAttribute('aria-pressed',String(current.id===id));
  menu.replaceChildren(new Option('Saved panels · '+panels.length,''));
  for(const p of panels){
   const time=new Date(p.time).toLocaleTimeString();
   menu.append(new Option((p.key===key?'Here · ':'')+titles.get(p.id)+' · '+time+' · '+p.key.slice(0,4),p.key));
  }
 }
 function save(activate=false){
  if(!current)return;
  const inputs=current.snapshotInputs();
  baseline=records().save(current.id,inputs,key,baseline,{activate,fromHand});
  key=baseline.key;
  // An orbit can fork a stale copy without any owner input event.
  const nav=page.history;
  if(nav.state?.paintPanel!==key)nav.replaceState({...nav.state,paintPanel:key},'');
  status.textContent='';show();
 }
 // A cold redirect can leave the outgoing sheet animating until pagehide.
 // Its later poses must not turn into new working copies after interruption.
 const checkpoint=()=>{if(!departing)try{save();}catch(e){warn(e);}};
 const stay=()=>{departing=false;};
 for(const event of ['pageshow','pointerdown','keydown','wheel'])page.addEventListener(event,stay,{capture:true,passive:true});
 const restore=p=>open(p.id,p.inputs,{panel:p.key,baseline:p});
 async function visit(){
  if(!current&&!records().last())await open(hand,{});
  save();
  status.textContent='Opening the scored blue panel on its own revision…';
  const response=await fetch('/api/runtime-config',{cache:'no-store'});
  if(!response.ok)throw Error('Cannot verify the current revision');
  const {source}=await response.json();
  save();
  const target=current?.id===hand?records().interrupt(baseline):fromHand??key;
  const url=blueStudy(source,target);
  status.textContent='Opening the scored blue panel on its own revision…';
  departing=true;
  try{location.assign(url);}catch(error){stay();throw error;}
 }
 async function navigate(action){
  if(busy)return;
  busy=true;node.setAttribute('aria-busy','true');
  try{
   status.textContent='';
   if(action==='neural')return await open(blue,{});
   if(action==='craquelure')return await open(craquelure,{});
   if(action==='peel')return await open(hand,{});
   if(action==='compare')return await open(fit,{mode:'compare'});
   if(action==='return'){
    const target=returnKey(records().all());
    if(!target)throw Error('No previous hand panel');
    return await restore(records().read(target));
   }
   if(action==='blue')return await visit();
   const p=action==='resume'?records().last():records().read(action);
   return p?await restore(p):await open(hand,{});
  }catch(e){warn(e);throw e;}
  finally{busy=false;node.removeAttribute('aria-busy');menu.value='';}
 }
 node.addEventListener('click',e=>{
  const action=e.target.closest('[data-paint]')?.dataset.paint;
  if(action)void navigate(action).catch(()=>{});
 });
 menu.onchange=()=>{if(menu.value)void navigate(menu.value).catch(()=>{});};
 // Orbit has no experiment edit event. Capture its final camera, and sample
 // again synchronously at every exit, including reload and a branch visit.
 controls.addEventListener('end',checkpoint);
 page.addEventListener('pagehide',checkpoint);
 return {
  navigate,
  beforeFreshSpecimen(id){
   if(current?.id!==id)return;
   // Finish the worked record while it still has the old sheet and camera.
   // Reset's ensuing inputs change starts a separate panel at the same view.
   save();
   key=undefined;baseline=undefined;
  },
  beforeClose(study){
   if(current!==study)return;
   save();
   if(current.id===hand)fromHand=records().interrupt(baseline);
   current=null;key=undefined;baseline=undefined;show();
  },
  mounted(study,context){
   stay();
   if(!titles.has(study.id))return;
   current=study;key=context?.panel;baseline=context?.baseline;
   // A saved comparison owns its particular return, even across reloads.
   // Only an unassociated new inspection may consult the lab's last hand.
   try{
    if(study.id===fit){
     if(baseline)fromHand=baseline.fromHand;
     else if(!fromHand){
      const recent=records().hand();
      if(recent)fromHand=records().interrupt(recent);
     }
    }
    save(true);
   }catch(e){warn(e);}
  },
  changed(id){if(current?.id===id)checkpoint();},
  panel:()=>key,
 };
}
