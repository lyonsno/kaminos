import {FLAME_PROPERTY_GROUPS,FLAME_EMITTER_QUICK_GROUPS,flamePropertyApplies,flameEmissionControlApplies,
 flamePropertyInputType,flameControlDisplayValue,flameControlSourceValue,authoredFlameShapeOptions} from './flame-authoring.mjs';
import {volumeControlTooltip} from './volume-control-descriptions.mjs';

// Only accepted descriptors come from the worker. Original controls supply the
// shared field grammar; their values and handlers never own these edits.
export function createSceneWorkerFireInspector({document,root,section,readUi,call,busy=()=>false,available=()=>true,report=()=>{}}){
 let closed=false,selected=null,version=0,loading=false,editing=false,settings=null,observed=null,failed=false;
 const controls=[];
 let generation;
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
 function disabled(){for(const {input,descriptor}of controls)input.disabled=loading||editing||busy()||descriptor.disabled===true;}
 function showFailure(error){
  failed=true;report('Fire: '+error.message);root.replaceChildren();controls.length=0;
  const message=node('p',error.message);message.setAttribute('role','alert');const retry=node('button','Retry fire properties');retry.type='button';retry.onclick=()=>{refresh();render();};root.append(message,retry);
 }
 async function inspect(id,ticket){
  try{const result=await call('fire.inspect',{id},{readOnly:true});if(!current(id,ticket))return;settings=check(result,id);generation=result.generation;observed=observation();failed=false;paint();}
  catch(error){if(current(id,ticket))showFailure(error);}
  finally{if(current(id,ticket)){loading=false;disabled();}}
 }
 async function edit(id,key,input,descriptor){
  if(loading||editing||busy()||!settings||selection()!==id)return;
  let next=input.type==='checkbox'?(typeof descriptor.checked==='boolean'||typeof descriptor.value==='boolean'?input.checked:input.checked?1:0)
   :input.tagName==='SELECT'?input.value:flameControlSourceValue(key,input.value);
  if(input.type==='number'){
   if(!input.value.trim()||!Number.isFinite(Number(next))||input.validity?.valid===false){report('Enter a valid finite value');return;}
   next=Number(next);
  }
  editing=true;disabled();const ticket=version;
  try{const result=await call('fire.edit',{id,key,value:next,...(generation!==undefined?{generation}:{})});if(!current(id,ticket))return;settings=check(result,id);generation=result.generation;observed=observation();failed=false;paint();}
  catch(error){if(current(id,ticket)){report('Fire: '+error.message);paint();}}
  finally{editing=false;if(!closed){render();disabled();}}
 }
 function paint(){
  if(closed||!selected||!settings)return;root.replaceChildren();controls.length=0;
  const domain=selected==='flame-field';
  root.append(node('h3',domain?'Fire & smoke':'Flame emitter'));
  const scope=node('p',domain?'These settings control the shared fire simulation.':'Emitter & feed controls this source. Appearance, reaction and wind controls affect the shared fire simulation.');scope.className='flame-scope';root.append(scope);
  const groups=domain?FLAME_PROPERTY_GROUPS.filter(group=>group.scope!=='emitter'):[...FLAME_PROPERTY_GROUPS.filter(group=>group.scope==='emitter'),...FLAME_EMITTER_QUICK_GROUPS];
  const mode={toneMapping:value('volume-tone-mapping'),intermediateMode:value('volume-world-smoke-intermediate'),
   supportActive:!!settings&&(['volume-boundary-sidecar-view','volume-reaction-live-view'].some(key=>value(key)!==undefined&&!['off','boundary_fire'].includes(value(key)))||value('volume-raymarch-mode')==='numerical'&&Number(value('volume-flame-priority'))>0)};
  const used=new Set();
  for(const group of groups){
   const details=node('details');details.className='flame-inspector-section';details.open=!!group.open;details.dataset.flameGroup=group.name;details.append(node('summary',group.name));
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
    const accepted=value(key);
    if(input.type==='checkbox')input.checked=typeof accepted==='boolean'?accepted:Number(accepted)>=.5;
    else input.value=String(flameControlDisplayValue(key,accepted));
    const id=selected;input.addEventListener('change',()=>{void edit(id,key,input,descriptor);});controls.push({input,descriptor});row.append(grip,input);details.append(row);
   }
   if(count)root.append(details);
  }
  if(!controls.length)root.append(node('p','No editable fire settings are available for this selection.'));
  disabled();
 }
 function render(){
  if(closed)return;const id=selection();
  section.hidden=!id;
  if(id!==selected){selected=id;version++;settings=null;observed=null;loading=false;failed=false;root.replaceChildren();controls.length=0;}
  if(!id)return;
  if(!available())return;
  if(loading&&!same(observed,observation())){version++;loading=false;}
  if(!loading&&!editing&&!same(observed,observation())){
   observed=observation();loading=true;failed=false;const ticket=++version;
   root.replaceChildren(node('p','Loading fire properties…'));controls.length=0;void inspect(id,ticket);
  }else if(!failed)disabled();
 }
 function refresh(){observed=null;version++;loading=false;}
 return Object.freeze({render,refresh,dispose(){closed=true;version++;settings=null;controls.length=0;root.replaceChildren();section.hidden=true;}});
}
