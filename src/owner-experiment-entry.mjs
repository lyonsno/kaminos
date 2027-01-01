import {loadExperimentContributions,openExperiment} from './workbench-experiments.mjs';

// Owner setup is frontend state. Recovery carries it in the hash so the
// immutable recipe wrapper keeps its own strict query parameters.
export function readOwnerExperimentAddress({search='',hash=''}={}) {
 const query=new URLSearchParams(search),fragment=new URLSearchParams(hash.replace(/^#/,''));
 const params=query.has('experiment')?query:fragment;
 return {id:params.get('experiment'),inputsText:params.get('experiment_inputs')??'{}'};
}

// A named scene owns the saved optical tune. Another explicitly selected
// experiment still owns its own inputs (for example the kiln-study route).
export function sceneOwnerExperimentAddress(opticalParticleSetup,address) {
 if(opticalParticleSetup==null||(address?.id&&address.id!=='optical-particles'))return address;
 return {id:'optical-particles',inputsText:JSON.stringify(opticalParticleSetup)};
}

// A saved-basin page's query is a strict settings-preset recipe that admission
// validates exactly, so its owner setup lives in the hash; ordinary pages keep
// a shareable query.
export function writeOwnerExperimentAddress(href,{id,inputs}) {
 const url=new URL(href),hash=new URLSearchParams(url.hash.slice(1));
 for(const key of ['experiment','experiment_inputs']){url.searchParams.delete(key);hash.delete(key);}
 const target=url.searchParams.has('settings_preset')?hash:url.searchParams;
 if(id){target.set('experiment',id);target.set('experiment_inputs',JSON.stringify(inputs));}
 url.hash=hash.toString();return url.href;
}

/** The Workbench's own catalogue of experiments: what `discover` is when the installer names none. */
export async function discoverOwnerExperiments({fetch=globalThis.fetch}={}) {
 const response=await fetch('/api/workbench-experiments',{cache:'no-store'});
 if(!response.ok)throw Error('Experiment discovery HTTP '+response.status);
 return (await response.json()).experiments;
}

/**
 * Discovery is metadata only; opening is explicit and serialized with disposal.
 *
 * onMounted(experiment, context) hears each experiment once it is mounted and
 * shown, before onChange announces it; context is the third argument open()
 * was given. beforeClose(experiment) is awaited before an open experiment is
 * disposed, by close() or by opening another. If it throws, the close is
 * refused: the experiment stays open, the chooser goes back to it and the call
 * rejects. An open() refused this way says why in the status line, as any
 * failed open does; a close() leaves that to whoever asked. It is not asked
 * about an experiment whose open failed. An experiment that throws while it is
 * disposed is closed all the same: the call rejects with the reason, and
 * onChange hears that nothing is open.
 */
export async function installOwnerExperimentEntry({document,root,host,discover=discoverOwnerExperiments,worker=false,onOpen=()=>{},onChange=()=>{},onMounted=()=>{},beforeClose=()=>{}}) {
 const section=document.createElement('section');section.className='owner-experiment-entry';
 section.innerHTML='<label>Experiment<select aria-label="Workbench experiment"><option value="">Choose an experiment…</option></select></label><button type="button">Refresh experiments</button><div class="owner-experiment-status" role="status"></div><div class="owner-experiment-diagnostics"></div><div class="owner-experiment-content"></div>';
 root.append(section);
 const select=section.querySelector('select'),refresh=section.querySelector('button'),status=section.querySelector('[role=status]'),content=section.querySelector('.owner-experiment-content');
 const diagnostics=section.querySelector('.owner-experiment-diagnostics');
 let definitions=[],current=null,pending=Promise.resolve(),selected=null,currentModuleUrl=null,catalogueRequest=0;
 const serial=action=>{const result=pending.then(action);pending=result.catch(()=>{});return result;};
 const fail=error=>{status.textContent=error.message||String(error);};
 async function close({ask=true}={}){
  if(current){
   if(ask){try{await beforeClose(current);}catch(error){select.value=current.id;throw error;}}
   const old=current;current=null;selected=null;currentModuleUrl=null;
   // Nothing is open from here on, even when disposing it throws. What it mounted goes, and the chooser, the status
   // line and the address let go of it before the error goes on. Undoing a failed open sees to those three itself.
   try{await old.dispose();}catch(error){
    content.replaceChildren();
    if(ask){
     select.value='';status.textContent='';
     try{await onChange({id:null,inputs:null});}catch(second){console.error('Announcing that '+old.id+' is closed:',second);}
    }
    throw error;
   }
  }
  content.replaceChildren();
 }
 const api={
  list:()=>definitions.map(({id,title,moduleUrl,error,unavailable})=>({id,title,moduleUrl,...(error?{error}:{}),...(unavailable?{unavailable}:{})})),
  state:()=>({id:current?.id??null,selected,moduleUrl:currentModuleUrl}),
  async refresh(){
   const request=++catalogueRequest;
   refresh.disabled=true;refresh.textContent='Refreshing…';
   try{
    const next=await loadExperimentContributions(await discover(),{worker});
    if(request!==catalogueRequest)return api.list();
    definitions=next;
    select.replaceChildren(new Option('Choose an experiment…',''),...definitions.map(d=>{const option=new Option(d.unavailable?d.title+' · page only':d.title??d.moduleUrl??'Unavailable experiment',d.id??'');option.disabled=Boolean(d.error||d.unavailable);return option;}));
    diagnostics.textContent=definitions.filter(d=>d.error).map(d=>d.error).join('\n');
    select.value=current?.id??'';
    if(!definitions.length)diagnostics.textContent='No owner experiments found';
    return api.list();
   }catch(error){
    if(request===catalogueRequest)diagnostics.textContent='Experiment discovery: '+(error.message||String(error));
    throw error;
   }finally{
    if(request===catalogueRequest){refresh.disabled=false;refresh.textContent='Refresh experiments';}
   }
  },
  open(id,inputs={},context){return serial(async()=>{
   const definition=definitions.find(d=>d.id===id);if(!definition)throw Error('Unknown experiment: '+id);if(definition.error||definition.unavailable)throw Error(definition.error||definition.unavailable);
   try{await close();}catch(error){fail(error);throw error;}
   status.textContent='Opening '+definition.title+'…';
   // An experiment may settle on other inputs while it opens; those are the ones to announce.
   let currentInputs=inputs;
   try{
    await onOpen(definition,inputs);
    current=await openExperiment(definition,{host,inputs,onInputsChange:value=>{currentInputs=value;onChange({id,inputs:value,moduleUrl:definition.moduleUrl});}});
    selected=id;currentModuleUrl=definition.moduleUrl;
    await current.mount({root:content,document});
    const result=await current.read();
    select.value=id;status.textContent=definition.title;
    onMounted(current,context);
    onChange({id,inputs:currentInputs,moduleUrl:definition.moduleUrl});
    return result;
   }catch(error){
    // Say what went wrong before undoing anything. Disposing the experiment or announcing that nothing is open
    // may throw as well, and that is reported without taking the place of what went wrong first.
    fail(error);select.value='';
    for(const undo of [()=>close({ask:false}),()=>onChange({id:null,inputs:null})]){
     try{await undo();}catch(second){console.error('Undoing the failed open of '+definition.title+':',second);}
    }
    throw error;
   }
  });},
  snapshotOpticalParticleSetup:()=>current?.id==='optical-particles'?current.snapshotInputs():null,
  read:()=>{if(!current)throw Error('No experiment open');return current.read();},
  invoke:(name,input)=>serial(async()=>{if(!current)throw Error('No experiment open');return current.invoke(name,input);}),
  close:()=>serial(async()=>{try{await close();}catch(error){select.value=current?.id??'';throw error;}select.value='';status.textContent='';onChange({id:null,inputs:null});}),
 };
 select.addEventListener('change',()=>{if(select.value)api.open(select.value).catch(fail);else api.close().catch(fail);});
 refresh.addEventListener('click',()=>api.refresh().catch(()=>{}));
 await api.refresh();return api;
}
