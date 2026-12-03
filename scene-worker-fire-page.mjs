import {createFlameViewTabs,FLAME_PROPERTY_GROUPS,FLAME_EMITTER_QUICK_GROUPS,flamePropertyApplies,flameEmissionControlApplies,
 flamePropertyInputType,flameControlDisplayValue,flameControlSourceValue,authoredFlameShapeOptions} from './flame-authoring.mjs';
import {installRelativeNumberDrag} from './scene-control-history.mjs';
import {assemblySelection} from './scene-assembly.mjs';
import {volumeControlTooltip} from './volume-control-descriptions.mjs';

// Only accepted descriptors come from the worker. Original controls supply the
// shared field grammar; their values and handlers never own these edits.
export function createSceneWorkerFireInspector({document,root,section,particleQualityHost,readUi,call,busy=()=>false,available=()=>true,report=()=>{}}){
 let closed=false,selected=null,version=0,loading=false,editing=false,settings=null,observed=null,failed=false;
 const controls=[];
 const drafts=new WeakSet();
 const openGroups=new Map();
 function clearControls(){
  for(const {drag} of controls)drag?.dispose();
  controls.length=0;
 }
 let generation,scrub=null,activeView='look',layoutKey=null;
 function sourceButtons(){
  const {objects=[],groups=[]}=readUi();
  return objects.filter(row=>row.type==='flame-emitter').map(({id,label})=>({
   id,label,selectable:assemblySelection({ids:[id],activeId:id},groups).activeId===id
  }));
 }
 const node=(tag,text)=>{const value=document.createElement(tag);if(text!==undefined)value.textContent=text;return value;};
 function selection(){
  const ui=readUi(),ids=ui?.selection?.ids??[],id=ui?.selection?.activeId;
  return ids.length===1&&(id==='flame-field'&&ui.fields?.some(row=>row.id===id)||ui?.objects?.some(row=>row.id===id&&row.type==='flame-emitter'))?id:null;
 }
 function observation(){const ui=readUi();return {objects:ui?.objects,document:ui?.document,history:JSON.stringify([ui?.history?.undoCount,ui?.history?.redoCount,ui?.history?.replaying])};}
 const same=(a,b)=>a&&b&&a.objects===b.objects&&a.document===b.document&&a.history===b.history;
 const current=(id,ticket)=>!closed&&selected===id&&selection()===id&&version===ticket;
 function check(result,id){
  if(result?.id!==id)throw Error('Worker fire inspector response identity does not match selection');
  if(!result.settings||typeof result.settings!=='object'||Array.isArray(result.settings))throw Error('Worker fire inspector response has no accepted settings');
  for(const [key,value]of Object.entries(result.settings))if(!value||typeof value!=='object'||Array.isArray(value)
   ||!['value','rawValue','checked'].some(name=>Object.hasOwn(value,name)))throw Error('Invalid worker fire setting: '+key);
  return structuredClone(result.settings);
 }
 const value=key=>{const descriptor=settings?.[key];return descriptor?.rawValue??descriptor?.value??descriptor?.checked;};
 function disabled(){for(const {input,descriptor}of controls)input.disabled=editing||busy()||descriptor.disabled===true;}
 function showFailure(error){
  failed=true;layoutKey=null;report('Fire: '+error.message);clearControls();root.replaceChildren();
  const message=node('p',error.message);message.setAttribute('role','alert');const retry=node('button','Retry fire properties');retry.type='button';retry.onclick=()=>{refresh();render();};root.append(message,retry);
 }
 function accept(result,id,committed=false){
  const next=check(result,id),replaced=generation!==result.generation;
  settings=next;generation=result.generation;observed=observation();failed=false;
  // Descriptor limits and source membership change the controls themselves.
  // Most replies only change values and should leave focus and scroll alone.
  const shape=Object.entries(next).map(([key,{value,rawValue,checked,...schema}])=>[key,schema,typeof (rawValue??value??checked)]);
  const visibility=['volume-tone-mapping','volume-world-smoke-intermediate','volume-boundary-sidecar-view','volume-reaction-live-view','volume-raymarch-mode','volume-flame-priority','volume-emitter-source-law'].map(value);
  const key=JSON.stringify([shape,visibility,id==='flame-field'?sourceButtons():null]);
  if(key!==layoutKey||replaced){layoutKey=key;paint();return;}
  for(const {input,key} of controls){
   if(!committed&&drafts.has(input)&&document.activeElement===input)continue;
   updateField(input,key);
  }
 }
 function updateField(input,key){
  const accepted=value(key);
  if(input.type==='checkbox')input.checked=typeof accepted==='boolean'?accepted:Number(accepted)>=.5;
  else input.value=String(flameControlDisplayValue(key,accepted));
 }
 async function inspect(id,ticket){
  try{const result=await call('fire.inspect',{id},{readOnly:true});if(current(id,ticket))accept(result,id);}
  catch(error){if(current(id,ticket))showFailure(error);}
  finally{if(current(id,ticket)){loading=false;disabled();}}
 }
 async function edit(id,key,input,descriptor){
  if(editing||busy()||!settings||selection()!==id)return;
  let next=input.type==='checkbox'?(typeof descriptor.checked==='boolean'||typeof descriptor.value==='boolean'?input.checked:input.checked?1:0)
   :input.tagName==='SELECT'?input.value:flameControlSourceValue(key,input.value);
  if(input.type==='number'){
   if(!input.value.trim()||!Number.isFinite(Number(next))||input.validity?.valid===false){updateField(input,key);report('Enter a valid finite value');return;}
   next=Number(next);
   if(next===Number(value(key)))return;
  }
  if(loading)refresh();
  editing=true;disabled();const ticket=version;
  try{const result=await call('fire.edit',{id,key,value:next,...(generation!==undefined?{generation}:{})});if(!current(id,ticket))return;accept(result,id,true);}
  catch(error){if(current(id,ticket)){report('Fire: '+error.message);updateField(input,key);}}
  finally{editing=false;if(!closed){render();disabled();}}
 }
 // One outstanding worker edit and the latest pointer position. A slow
 // frame must not leave a backlog of intermediate pointer positions.
 function previewScrub(id,key,input){
  if(!input.classList?.contains('scrubbing')||!current(id,version))return;
  if(!scrub){
   if(busy()||editing)return;
   if(loading)refresh();
   scrub={input,id,key,generation,gestureId:crypto.randomUUID(),pending:null,running:null,ending:false};
  }
  const g=scrub;
  if(g.input!==input||g.ending)return;
  g.pending=Number(flameControlSourceValue(key,input.value));
  if(g.running)return;
  g.running=(async()=>{
   while(g.pending!==null){
    const next=g.pending;g.pending=null;
    await call('fire.edit',{id,key,generation:g.generation,gestureId:g.gestureId,phase:'preview',value:next},{gesture:true});
   }
  })().catch(error=>{g.error=error;g.pending=null;}).finally(()=>{g.running=null;});
 }
 async function finishScrub(g,cancel){
  if(g.ending)return;
  g.ending=true;if(cancel)g.pending=null;
  try{
   await g.running;
   await call('fire.edit',{id:g.id,key:g.key,generation:g.generation,gestureId:g.gestureId,phase:g.error||cancel?'cancel':'commit'},{gesture:true});
   if(g.error)throw g.error;
  }catch(error){report('Fire: '+error.message);}
  finally{if(scrub===g){scrub=null;refresh();render();}}
 }
 function paint(){
  if(closed||!selected||!settings)return;clearControls();root.replaceChildren();
  const domain=selected==='flame-field';
  root.append(node('h3',domain?'Fire & smoke':'Flame emitter'));
  const scope=node('p',domain?'These settings control the shared fire simulation.':'Emitter & feed controls this source. Appearance, reaction and wind controls affect the shared fire simulation.');scope.className='flame-scope';root.append(scope);
  if(domain){
   for(const source of sourceButtons()){
    const target={ids:[source.id],activeId:source.id};
    if(!source.selectable){
     root.append(node('p',(source.label||source.id)+' belongs to an assembly. Use assembly Edit Mode in the standard editor to place this emitter.'));
     continue;
    }
    const select=node('button','Select emitter · '+(source.label||source.id));
    select.className='btn';select.type='button';select.title='Select this source, then press G to move or S to scale';
    select.onclick=async()=>{
     if(busy()||selection()!=='flame-field')return;
     try{await call('scene.select',target);}catch(error){report(error.message);}
    };
    root.append(select);
   }
  }
  let panels;
  if(domain){
   const views=createFlameViewTabs(document,'worker-flame',activate);
   panels=views.panels;
   if(particleQualityHost)panels.get('quality').append(particleQualityHost);
   function activate(id){
    activeView=id;
    for(const [key,panel] of views.panels){
     const on=key===id,button=views.tabButtons.get(key);
     panel.hidden=!on;button.tabIndex=on?0:-1;button.setAttribute('aria-selected',String(on));
    }
   }
   const navigation=node('div');navigation.className='flame-inspector-navigation';
   navigation.append(views.tabs);root.append(navigation,...panels.values());activate(activeView);
  }
  const groups=domain?FLAME_PROPERTY_GROUPS.filter(group=>group.scope!=='emitter'):[...FLAME_PROPERTY_GROUPS.filter(group=>group.scope==='emitter'),...FLAME_EMITTER_QUICK_GROUPS];
  const mode={toneMapping:value('volume-tone-mapping'),intermediateMode:value('volume-world-smoke-intermediate'),
   supportActive:!!settings&&(['volume-boundary-sidecar-view','volume-reaction-live-view'].some(key=>value(key)!==undefined&&!['off','boundary_fire'].includes(value(key)))||value('volume-raymarch-mode')==='numerical'&&Number(value('volume-flame-priority'))>0)};
  const used=new Set();
  for(const group of groups){
   const details=node('details');details.className='flame-inspector-section';const groupId=selected+'|'+group.name;details.open=openGroups.get(groupId)??!!group.open;details.addEventListener('toggle',()=>{if(details.isConnected)openGroups.set(groupId,details.open);});details.dataset.flameGroup=group.name;details.append(node('summary',group.name));
   if(group.scope&&group.scope!=='emitter'){const note=node('p',group.scope);note.className='flame-scope';details.append(note);}
   let count=0;
   for(const [key,label]of group.fields){
    const descriptor=settings[key],source=document.getElementById(key);
    if(!descriptor||!source||used.has(key)||!flamePropertyApplies(key,mode)||group.scope==='emitter'&&!flameEmissionControlApplies(key,value('volume-emitter-source-law')))continue;
    if(source.closest?.('[data-volume-ui-retired],[data-volume-retired-control-state]'))continue;
    used.add(key);count++;
    const row=node('div'),grip=node('label',label),input=node(source.tagName==='SELECT'?'select':'input');row.className='slider-row flame-property-row';row.dataset.flameControl=key;
    input.id='worker-fire-'+key;input.dataset.workerFireControl=key;input.className='transform-input';input.setAttribute('aria-label','Flame '+label);grip.htmlFor=input.id;grip.className='slider-label';
    input.title=grip.title=volumeControlTooltip(key)||label;
    if(source.tagName==='SELECT'){
     for(const item of key==='emitter-assay-family'?authoredFlameShapeOptions(source.options):source.options){const option=node('option',item.textContent);option.value=item.value;input.append(option);}
    }else{
     input.type=flamePropertyInputType(source);input.step='any';
     // The slider spans common radii. Authored sources accept any finite nonnegative radius.
     const bounds=key==='volume-immersed-radius'?{min:0,max:null}:descriptor;
     for(const bound of ['min','max']){const raw=Object.hasOwn(bounds,bound)?bounds[bound]:source[bound];input[bound]=raw===null||raw===undefined||raw===''?'':String(flameControlDisplayValue(key,raw));}
     input.dataset.authoringDragStep=source.dataset.authoringDragStep||(source.step==='any'?'.01':source.step||'.01');
    }
    updateField(input,key);
    const id=selected;input.addEventListener('change',()=>{drafts.delete(input);if(scrub?.input===input)void finishScrub(scrub,false);else void edit(id,key,input,descriptor);});row.append(grip,input);details.append(row);
    let drag;
    if(input.type==='number'){
     input.addEventListener('input',()=>{drafts.add(input);previewScrub(id,key,input);});
     input.addEventListener('blur',()=>{if(drafts.delete(input)&&!scrub)updateField(input,key);});
     input.addEventListener('pointercancel',()=>{if(scrub?.input===input)void finishScrub(scrub,true);drafts.delete(input);updateField(input,key);});
     drag=installRelativeNumberDrag({input,grip,step:Number(input.dataset.authoringDragStep)||.01});
     input.title=grip.title+' · '+input.title;
    }
    controls.push({input,key,descriptor,drag});
   }
   if(count)(panels?.get(group.view)??root).append(details);
  }
  if(!controls.length)root.append(node('p','No editable fire settings are available for this selection.'));
  disabled();
 }
 function render(){
  if(closed)return;const id=selection();
  section.hidden=!id;
  if(scrub){if(id!==scrub.id)void finishScrub(scrub,true);return;}
  if(id!==selected){selected=id;version++;settings=null;layoutKey=null;observed=null;loading=false;failed=false;clearControls();root.replaceChildren();}
  if(!id)return;
  if(!available())return;
  if(loading&&!same(observed,observation())){version++;loading=false;}
  if(!loading&&!editing&&!same(observed,observation())){
   observed=observation();loading=true;failed=false;const ticket=++version;
   if(!settings)root.replaceChildren(node('p','Loading fire properties…'));void inspect(id,ticket);
  }else if(!failed)disabled();
 }
 function refresh(){observed=null;version++;loading=false;}
 return Object.freeze({render,refresh,dispose(){closed=true;if(scrub)void finishScrub(scrub,true);version++;settings=null;clearControls();root.replaceChildren();section.hidden=true;}});
}
