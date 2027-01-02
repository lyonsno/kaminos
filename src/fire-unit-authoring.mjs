import {createFlameInspector,normalizePersistedFlamePresetControls} from './flame-authoring.mjs';
import {GRID_TUNING_FIELDS} from './volume-grid-tuning.mjs';
import {volumeAperturePatternValue} from './volume-runtime-control-values.mjs';
import {WORLD_CALIBRATION_FIELDS,SIMULATION_LEVER_FIELDS,captureWorldCalibration} from './volume-world-calibration.mjs';
import {installSceneControlHistory,installRelativeNumberDrag} from './scene-control-history.mjs';
// Dynamic inspectors use the same field interaction and transaction owners as
// main's initial inspector. Each source alias edits this unit's data target.
export function installFireUnitFieldEditing({root,edits,target,onError,numberDrag=installRelativeNumberDrag}){
 const histories=[],scrubs=[];
 for(const input of root.querySelectorAll('[data-authoring-alias]')){
  histories.push(installSceneControlHistory({controls:[input],edits,id:target,label:'Tune flame',onError}));
  if(input.type==='number')scrubs.push(numberDrag({input,grip:input.closest('.slider-row')?.querySelector('label')??input,
   step:Number(input.dataset.authoringDragStep)||.01,onStart:()=>histories.forEach(h=>h.commit())}));
 }
 const release=edits.subscribe(state=>{if(!state.active||state.active.id!==target)scrubs.forEach(s=>s.stop());});
 const close=()=>{histories.forEach(h=>h.commit());scrubs.forEach(s=>s.stop());};
 return {close,dispose(){close();release();histories.forEach(h=>h.dispose());scrubs.forEach(s=>s.dispose());}};
}
export function setFireUnitControlValue(node,value){
 if(node.id==='volume-ambient-boundary-width' && value===null){node.value='';return;}
 if(node.id==='volume-emitter-aperture-pattern'){if(['concentric','spiral'].includes(String(value))){node.value='shape';node.dataset.volumeRetiredPatternRequest=String(value);}else{node.value=String(value);delete node.dataset.volumeRetiredPatternRequest;}return;}
 if(node.type==='checkbox'){node.checked=value;return;}
 if(GRID_TUNING_FIELDS.some(([,id])=>id===node.id)&&node.tagName==='SELECT'&&String(value).trim()!==''&&Number.isFinite(Number(value))&&!Array.from(node.options).some(o=>o.value===String(value))){const option=node.ownerDocument.createElement('option');option.value=String(value);option.textContent=String(value);node.append(option);}
 if(node.type==='range'){node.min=String(Math.min(Number(node.min),Number(value)));node.max=String(Math.max(Number(node.max),Number(value)));node.step='any';}node.value=String(value);
}
export function createFireUnitControlDocument(document,settings){
 const copy=document.implementation.createHTMLDocument('Fire unit controls');
 for(const source of document.querySelectorAll('input[id],select[id],output[id]')){const node=source.cloneNode(true);if('value'in source)node.value=source.value;if('checked'in source)node.checked=source.checked;copy.body.append(node);}
 for(const axis of ['domControls','rendererControls','presentationControls'])for(const d of Object.values(settings?.[axis]??{})){let node=copy.getElementById(d.id);if(!node&&axis==='presentationControls'&&d.id==='raymarch-smoke-presentation'&&d.type==='button-state'){node=copy.createElement('input');node.id=d.id;node.type='hidden';copy.body.append(node);}if(!node)throw Error('Unsupported fire control '+d.id);setFireUnitControlValue(node,node.type==='checkbox'?d.value:(d.rawValue??d.value));}
 return copy;
}
// Each unit borrows the ordinary inspector with detached backing controls. A
// unit edit never writes the page singleton's controls or another unit.
export function mountFireUnitAuthoring({document,root,owner,edits,target,seedSettings,compile,seedControls,listBasins,loadBasin,saveBasin,onError}){
 const prefix=target.replaceAll(/[^a-zA-Z0-9-]/g,'-')+'-',copy=createFireUnitControlDocument(document,owner.capture().settings??seedSettings);
 const sourceHost=document.createElement('div'),simulationHost=document.createElement('div');
 sourceHost.dataset.fireUnitSourceProperties='';simulationHost.dataset.fireUnitSimulationProperties='';sourceHost.hidden=true;
 root.append(sourceHost,simulationHost);
 const settings=()=>owner.capture().settings??seedSettings;
 function project(value){for(const axis of ['domControls','rendererControls','presentationControls'])for(const d of Object.values(value?.[axis]??{})){
  const node=copy.getElementById(d.id);if(!node)throw Error('Unsupported fire control '+d.id);
  setFireUnitControlValue(node,node.type==='checkbox'?d.value:(d.rawValue??d.value));
 }}
 function snapshot(base=settings()){const value=structuredClone(base);for(const axis of ['domControls','rendererControls','presentationControls'])for(const d of Object.values(value[axis]??{})){
  const node=copy.getElementById(d.id);if(!node)continue;const raw=d.id==='volume-emitter-aperture-pattern'?volumeAperturePatternValue({value:node.value,requestedValue:node.dataset?.volumeRetiredPatternRequest}):node.value;
  d.value=node.type==='checkbox'?node.checked:['range','number'].includes(node.type)?Number(raw):raw;if('rawValue'in d)d.rawValue=node.type==='checkbox'?node.checked:raw;
 }return value;}
 let applying=false,inspector;
 function captureDetachedControlState(){
  const entries=[];
  for(const node of copy.querySelectorAll('input[id],select[id],output[id]')){
   entries.push({
    node,
    value:node.value,
    checked:node.checked,
    min:node.min,
    max:node.max,
    step:node.step,
    retiredPattern:node.dataset?.volumeRetiredPatternRequest,
    optionValues:node.tagName==='SELECT'?Array.from(node.options??[]).map(o=>o.value):null,
   });
  }
  return entries;
 }
 let acceptedDetachedCheckpoint=null;
 function restoreAcceptedDetachedState(){
  if(acceptedDetachedCheckpoint){
   for(const entry of acceptedDetachedCheckpoint){
    const {node}=entry;
    if(entry.optionValues&&node.tagName==='SELECT'){
     for(const opt of Array.from(node.options??[])){
      if(!entry.optionValues.includes(opt.value)){
       if(typeof opt.remove==='function')opt.remove();
       if(Array.isArray(node.children))node.children=node.children.filter(c=>c!==opt);
       if(Array.isArray(node.options))node.options=node.options.filter(o=>o!==opt);
      }
     }
    }
    if(entry.min!==undefined)node.min=entry.min;
    if(entry.max!==undefined)node.max=entry.max;
    if(entry.step!==undefined)node.step=entry.step;
    if('checked'in node)node.checked=entry.checked;
    if('value'in node)node.value=entry.value;
    if(node.dataset){
     if(entry.retiredPattern!==undefined)node.dataset.volumeRetiredPatternRequest=entry.retiredPattern;
     else delete node.dataset.volumeRetiredPatternRequest;
    }
   }
  }
  const current=owner.capture();
  project(current.settings??seedSettings);
  seedControls(copy,current.controls);
  inspector?.sync();
  acceptedDetachedCheckpoint=captureDetachedControlState();
 }
 function write(label='Tune fire simulation',nextSettings=snapshot()){
  const inGesture=edits.state().active?.id===target;
  try{
   const next={...owner.capture(),settings:nextSettings,controls:compile(copy,nextSettings)};
   applying=true;try{if(inGesture)edits.preview(next);else edits.apply(target,next,label);}finally{applying=false;}
  }catch(error){
   if(!inGesture){
    if(edits.state().active?.id===target)edits.cancel();
    restoreAcceptedDetachedState();
   }
   throw error;
  }
  inspector?.sync();
  if(!inGesture)acceptedDetachedCheckpoint=captureDetachedControlState();
 }
 function writeCalibration(patch,label='Tune simulation world scale'){for(const f of [...WORLD_CALIBRATION_FIELDS,...SIMULATION_LEVER_FIELDS])if(Object.hasOwn(patch,f.key))setFireUnitControlValue(copy.getElementById(f.id),patch[f.key]);write(label);}
 const byId=id=>{let node=root.querySelector(`[data-fire-control-id="${id}"]`)??root.querySelector(`[id="${id}"]`)??copy.getElementById(id);
  if(!node){const source=document.getElementById(id);if(source){node=source.cloneNode(true);copy.body.append(node);}}return node;};
 const facade=new Proxy(document,{get(object,key){if(key==='getElementById')return byId;const v=Reflect.get(object,key,object);return typeof v==='function'?v.bind(object):v;}});
 project(settings());seedControls(copy,owner.capture().controls);acceptedDetachedCheckpoint=captureDetachedControlState();
 for(const node of copy.querySelectorAll('input,select'))for(const event of ['input','change'])node.addEventListener(event,()=>{try{if(node.id==='volume-emitter-aperture-pattern')delete node.dataset.volumeRetiredPatternRequest;write();}catch(error){onError(error);}});
 let loadingBasin=false;
 inspector=createFlameInspector({document:facade,host:sourceHost,sharedHost:simulationHost,scopeDescription:'These controls edit this flame only.',onError,listBasins,writeValue:setFireUnitControlValue,
  readSourceRuntime:()=>owner.runtime.debugState().immersedSources?.sources?.[0]?.config??null,
  applyBasin:async(id,options={})=>{
   if(loadingBasin)throw Error('A basin is already loading');
   if(edits.state().active||edits.state().replaying)throw Error('Finish the current edit before applying a basin');
   const before=JSON.stringify(owner.capture().settings??null),history=JSON.stringify(edits.state());
   loadingBasin=true;
   try{
    const preset=await loadBasin(id,options);
    if(JSON.stringify(owner.capture().settings??null)!==before||JSON.stringify(edits.state())!==history)
     throw Error('The flame changed while the basin loaded; apply it again');
    try{project(preset);}catch(error){restoreAcceptedDetachedState();throw error;}
    write(`Apply basin: ${preset.source?.label||id}`,snapshot(preset));return preset;
   }finally{loadingBasin=false;}
  },
  saveBasin:({label})=>saveBasin(normalizePersistedFlamePresetControls(snapshot()),label),readSource:()=>settings().source??null,
  readPressureRuntime:()=>owner.runtime.debugState().pressureResolution,
  readWorldRuntime:()=>owner.runtime.debugState().worldSmoke,
  readWorldOverlay:()=>owner.worldOverlay(),setWorldOverlay:mode=>owner.setWorldOverlay(mode),
  readAppearanceRuntime:()=>owner.runtime.debugState().physicsAppearance,
  readRaymarchRuntime:()=>owner.runtime.debugState().opticalStepping,
  gridTuning:{idPrefix:prefix,isEnabled:()=>!root.closest('[hidden]'),read:()=>owner.capture().controls,validate:c=>owner.runtime.validateGridControls(c),
   calibration:{set:patch=>writeCalibration(patch),capture:()=>writeCalibration(captureWorldCalibration(owner.capture().controls,owner.root.scale.x),'Capture simulation world scale')},
   bindLiveField:(input,label='Tune pressure iterations')=>installSceneControlHistory({controls:[input],edits,id:target,label,onError}),
   apply:patch=>{for(const [key,id]of GRID_TUNING_FIELDS)if(Object.hasOwn(patch,key))setFireUnitControlValue(copy.getElementById(id),patch[key]);write('Change simulation grids');},
   live:(key,value)=>{const id=GRID_TUNING_FIELDS.find(f=>f[0]===key)[1];setFireUnitControlValue(copy.getElementById(id),value);write('Tune pressure iterations');}},
 });
 const editing=installFireUnitFieldEditing({root,edits,target,onError});
 for(const node of root.querySelectorAll('[id]'))if(!node.id.startsWith(prefix)){node.dataset.fireControlId=node.id;node.id=prefix+node.id;}
 for(const node of root.querySelectorAll('[for],[aria-controls],[aria-labelledby]'))for(const name of ['for','aria-controls','aria-labelledby']){const value=node.getAttribute(name);if(value&&!value.startsWith(prefix))node.setAttribute(name,prefix+value);}
 return {close(){editing.close();inspector.closeGrid();},setSourceMode(value){sourceHost.hidden=!value;simulationHost.hidden=!!value;},sync(){if(applying)return;project(settings());seedControls(copy,owner.capture().controls);inspector.sync();acceptedDetachedCheckpoint=captureDetachedControlState();},dispose(){editing.dispose();inspector.dispose?.();}};
}
