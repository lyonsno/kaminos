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
export function writeOwnerExperimentAddress(href,{id,inputs},{fragment=false}={}) {
 const url=new URL(href),hash=new URLSearchParams(url.hash.slice(1));
 // Freehand cuts in Paint can exceed the HTTP request line. Preserve every
 // point in the existing client-only fragment route, including on reload.
 const keepFragment=id==='paint-neural'||id==='enamel-craquelure'||fragment||url.searchParams.has('settings_preset')||(!url.searchParams.has('experiment')&&hash.has('experiment'));
 for(const key of ['experiment','experiment_inputs']){url.searchParams.delete(key);hash.delete(key);}
 const target=keepFragment?hash:url.searchParams;
 if(id){target.set('experiment',id);target.set('experiment_inputs',JSON.stringify(inputs));}
 url.hash=hash.toString();return url.href;
}

/** Discovery is metadata only; opening is explicit and serialized with disposal. */
export async function installOwnerExperimentEntry({document,root,host,discover,worker=false,onOpen=()=>{},onChange=()=>{},beforeClose=()=>{},onMounted=()=>{}}) {
 const section=document.createElement('section');section.className='owner-experiment-entry';
 section.innerHTML='<label>Experiment<select aria-label="Workbench experiment"><option value="">Choose an experiment…</option></select></label><button type="button">Refresh experiments</button><div class="owner-experiment-status" role="status"></div><div class="owner-experiment-diagnostics"></div><div class="owner-experiment-content"></div>';
 root.append(section);
 const select=section.querySelector('select'),refresh=section.querySelector('button'),status=section.querySelector('[role=status]'),content=section.querySelector('.owner-experiment-content');
 const diagnostics=section.querySelector('.owner-experiment-diagnostics');
 let definitions=[],current=null,pending=Promise.resolve(),selected=null,currentModuleUrl=null,catalogueRequest=0;
 const serial=action=>{const result=pending.then(action);pending=result.catch(()=>{});return result;};
 const fail=error=>{status.textContent=error.message||String(error);};
 async function close(checkpoint=true){if(current){if(checkpoint)await beforeClose(current);const old=current;current=null;selected=null;currentModuleUrl=null;await old.dispose();}content.replaceChildren();}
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
   try{await close();}catch(error){select.value=current?.id??'';fail(error);throw error;}
   status.textContent='Opening '+definition.title+'…';
   try{await onOpen(definition,inputs);current=await openExperiment(definition,{host,inputs,onInputsChange:value=>onChange({id,inputs:value,moduleUrl:definition.moduleUrl})});selected=id;currentModuleUrl=definition.moduleUrl;await current.mount({root:content,document});const result=await current.read();
    select.value=id;status.textContent=definition.title;onMounted(current,context);onChange({id,inputs,moduleUrl:definition.moduleUrl});return result;}
   catch(error){await close(false);select.value='';onChange({id:null,inputs:null});fail(error);throw error;}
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
