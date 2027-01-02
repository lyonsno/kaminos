import {HEAT_BANDS,SOOT_PING,HEAT_PING} from '../src/volume-particle-inspector.mjs';
import {bindParticleNumber} from '../src/particle-number-control.mjs';
import {DISTRIBUTED_PARTICLE_LIGHT_FLAGS} from '../src/volume-particle-distributed-lighting.mjs';
import {distributedLightControls,distributedLightInactive,distributedLightStatus} from './particle-distributed-lighting-controls.mjs';

const SVG='http://www.w3.org/2000/svg';
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));

export function mountParticleLivePopups({document,root,lightingHost=root,particleQualityHost,controls,readCoverage,coverageHistory,readSupport,readSmokeAvailable,readCarrierView,setCarrierView,readSmokeGrid,readHandoff,readLighting,setLighting,readPyramidLight,setPyramidLight,edits=document.defaultView.kaminosSceneEdits}){
 const win=document.defaultView;
 const create=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
 const cleanups=[];
 function popup(launcherHost,id,title,key,onToggle){
  const panel=create('section'),header=create('header'),name=create('strong',title),close=create('button','Close'),launcher=create('button',title+' · Alt-'+key);
  panel.id=id;panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',title);panel.tabIndex=-1;
  panel.style.cssText='position:fixed;z-index:180;top:60px;right:16px;width:min(370px,calc(100vw - 32px));box-sizing:border-box;max-height:calc(100vh - 76px);overflow:auto;padding:14px;border:1px solid #62788a;border-radius:12px;background:#1b2633;color:#ecf1f7;box-shadow:0 8px 28px #0009;font:13px system-ui';
  panel.className='particle-live-popup';
  header.style.cssText='display:flex;justify-content:space-between;align-items:center;margin-bottom:9px';
  launcher.type=close.type='button';launcher.setAttribute('aria-controls',id);launcher.setAttribute('aria-expanded','false');
  header.append(name,close);panel.append(header);document.body.append(panel);launcherHost.append(launcher);
  const toggle=()=>{
   const opening=panel.hidden;panel.hidden=!opening;launcher.setAttribute('aria-expanded',String(opening));
   onToggle?.(opening);
   if(opening){panel.focus({preventScroll:true});sync(true);}else{if(key==='P')finishCurve(false);if(panel.contains(document.activeElement))document.activeElement.blur();}
  };
  close.addEventListener('click',toggle);launcher.addEventListener('click',toggle);
  return {panel,toggle};
 }
 const style=create('style');
 style.textContent=`
  :is(.particle-live-popup,.particle-coverage-controls) { color-scheme: dark }
  :is(.particle-live-popup,.particle-coverage-controls) :is(button,select,input[type=number]) {
   background:#111a23;color:#ecf1f7;border:1px solid #506171;border-radius:4px;padding:2px 6px;font:inherit
  }
  :is(.particle-live-popup,.particle-coverage-controls) input[type=number] { width:100%;box-sizing:border-box;text-align:right;font-variant-numeric:tabular-nums }
  .particle-live-popup input[type=checkbox] { justify-self:start;accent-color:#8bd8f3 }
  :is(.particle-live-popup,.particle-coverage-controls) :focus-visible { outline:2px solid #8bd8f3;outline-offset:2px }
 `;
 document.head.append(style);
 const light=popup(lightingHost,'particle-live-lighting','Distributed lighting','F');
 const coverageBody=create('div');
 const inline=particleQualityHost?create('details'):null;
 const cover=popup(root,'particle-live-coverage','Particle coverage','P',opening=>{
  if(!inline)return;
  finishCurve(false);
  if(coverageBody.contains(document.activeElement))document.activeElement.blur();
  (opening?cover.panel:inline).append(coverageBody);
  inline.hidden=opening;
 });
 if(inline){
  inline.className='flame-inspector-section';inline.open=true;
  coverageBody.className='particle-coverage-controls';
  inline.append(create('summary','Particle coverage'),coverageBody);particleQualityHost.append(inline);
  inline.addEventListener('toggle',()=>{if(inline.open)sync(true);});
 }else cover.panel.append(coverageBody);
 for(const [a,b] of [[light,cover],[cover,light]])a.panel.addEventListener('focusin',()=>{if(!b.panel.hidden)b.toggle();});
 const keyHandler=event=>{
  if(event.key==='Escape'){
   if(coverageBody.contains(event.target)&&finishCurve(false)){event.preventDefault();event.stopPropagation();return;}
   const active=[cover,light].find(item=>!item.panel.hidden&&item.panel.contains(document.activeElement))
    ??[cover,light].find(item=>!item.panel.hidden);
   if(active?.panel.contains(event.target)&&event.target?.closest?.('input,textarea'))return;
   if(active){event.preventDefault();event.stopPropagation();if(active!==cover||!finishCurve(false))active.toggle();}
   return;
  }
  if(event.repeat||!event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
  const item=event.code==='KeyF'?light:event.code==='KeyP'?cover:null;
  if(item){event.preventDefault();event.stopPropagation();const other=item===light?cover:light;if(item.panel.hidden&&!other.panel.hidden)other.toggle();item.toggle();sync(true);}
 };
 document.addEventListener('keydown',keyHandler,true);
 const lightNote=create('p','Light gain scales the distributed light reaching the smoke. Use scene settings restores the scene’s lighting cadence.');
 const lightStatus=create('p');lightStatus.setAttribute('role','status');lightStatus.style.cssText='min-height:2em;color:#b4cddd;margin-bottom:0';
 const useScene=create('button','Use scene settings');useScene.type='button';
 useScene.addEventListener('click',()=>{void Promise.resolve().then(()=>doLighting(null)).catch(lightFailed);});
 const lightQuality=create('p');lightQuality.style.cssText='color:#b4cddd;margin:8px 0';
 const lightError=create('p');lightError.setAttribute('role','alert');lightError.style.color='#ffc181';lightError.hidden=true;
 const lightFields=[];
 const row=(name,input)=>{
  const label=create('label'),caption=create('span',name);input.setAttribute('aria-label',name);
  label.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) minmax(9.3em,auto);gap:12px;align-items:center;margin:8px 0';label.append(caption,input);return {label,caption};
 };
 const gridWidth=key=>key==='volumeGrid'||key==='sourceGrid';
 const qualityStep=(key,s)=>key==='directions'?2:gridWidth(key)?(s?.widthStep??1):null;
 const liveValues=s=>s?.requested??{enabled:true,intervalMs:250,...s?.native};
 let pendingLighting=0;
 async function doLighting(patch){
  pendingLighting++;
  try{const result=await setLighting(patch);lightError.hidden=true;return result;}
  finally{pendingLighting--;sync(true);}
 }
 const lightFailed=e=>{lightError.hidden=false;lightError.textContent=e.message;};
 const pyramidFieldGroups=[];let pendingPyramid=0;
 async function doPyramidLight(patch){
  pendingPyramid++;
  try{const result=await setPyramidLight(patch);lightError.hidden=true;return result;}
  finally{pendingPyramid--;sync(true);}
 }
 function buildPyramidSection(container,attrName){
  const fields=[],statusEl=create('p'),errorEl=create('p');
  errorEl.setAttribute('role','alert');errorEl.style.cssText='color:#ffc181;margin:4px 0 0;font-size:12px';errorEl.hidden=true;
  const showSectionError=e=>{errorEl.hidden=false;errorEl.textContent=e.message;lightFailed(e);};
  const clearSectionError=()=>{errorEl.hidden=true;lightError.hidden=true;};
  for(const [key,name,tip,{min=0,max,step=.05}] of distributedLightControls){
   const isFlag=DISTRIBUTED_PARTICLE_LIGHT_FLAGS.includes(key);
   const input=create('input');input.type=isFlag?'checkbox':'number';
   input.dataset[attrName]=key;
   const {label,caption}=row(name,input);
   if(tip){label.title=tip;input.title=tip;}
   container.append(label);fields.push({key,input});
   if(isFlag){
    input.addEventListener('change',()=>{void Promise.resolve().then(()=>doPyramidLight({[key]:input.checked})).then(clearSectionError,e=>{sync(true);showSectionError(e);});});
   }else{
    input.min=String(min);input.step=key==='distributedPyramidWidth'?'1':'any';if(max!==undefined)input.max=String(max);
    const snapInt=key==='distributedPyramidWidth';
    const binding=bindParticleNumber({input,read:()=>readPyramidLight()?.settings?.[key]??0,apply:v=>doPyramidLight({[key]:v}),onError:showSectionError,onAccepted:clearSectionError,scrubCommit:snapInt?'release':'live'});
    const drag=controls.installNumberDrag?.({input,grip:caption,step,...(snapInt?{snap:v=>Math.max(0,Math.round(v))}:{})});
    cleanups.push(()=>{binding.dispose();drag?.dispose?.();});
   }
  }
  statusEl.setAttribute('role','status');statusEl.style.cssText='color:#b4cddd;margin:6px 0 0;font:12px monospace';
  container.append(statusEl,errorEl);
  pyramidFieldGroups.push({fields,statusEl,errorEl});
 }
 let inlinePyramid=null;
 if(readPyramidLight&&setPyramidLight){
  const pyrBox=create('fieldset');
  pyrBox.style.cssText='margin:0 0 12px;padding:6px 10px 10px;min-width:0;border:1px solid #506171;border-radius:6px';
  pyrBox.append(create('legend','Pyramid distributed lighting'));
  buildPyramidSection(pyrBox,'pyramidPopup');
  light.panel.append(pyrBox);
  if(particleQualityHost){
   inlinePyramid=create('details');inlinePyramid.className='flame-inspector-section';inlinePyramid.open=true;
   const inlineBody=create('div');inlineBody.className='particle-coverage-controls';
   buildPyramidSection(inlineBody,'pyramidInline');
   inlinePyramid.append(create('summary','Pyramid distributed lighting'),inlineBody);
   if(inline)inline.before(inlinePyramid);else particleQualityHost.prepend(inlinePyramid);
   inlinePyramid.addEventListener('toggle',()=>{if(inlinePyramid.open)sync(true);});
  }
 }
 for(const [key,name,type,min,step,max] of [
  ['enabled','Distributed lighting','checkbox'],['intervalMs','Refresh interval (ms)','number',1,10],
  ['gain','Light gain','number',0,.05],
  ['directions','Directions','number',2,2],
  ['volumeGrid','Receiver grid width','number',1,1],
  ['sourceGrid','Transport grid width','number',1,1],['environmentBlur','Environment blur','number',0,.025,1],
  ['lightSurfaces','Light scene surfaces','checkbox'],
 ]){
  const input=create('input');input.type=type;
  const {label,caption}=row(name,input);light.panel.append(label);lightFields.push({key,input});
  if(type==='checkbox')input.addEventListener('change',()=>{void Promise.resolve().then(()=>doLighting({[key]:input.checked})).catch(e=>{sync(true);lightFailed(e);});});
  else{
   input.min=String(min);input.step=String(step);if(max!==undefined)input.max=String(max);
   const quality=qualityStep(key,null)!==null;
   const binding=bindParticleNumber({input,read:()=>liveValues(readLighting())[key],apply:v=>doLighting({[key]:v}),onError:lightFailed,onAccepted:()=>{lightError.hidden=true;},scrubCommit:quality?'release':'live'});
   const drag=controls.installNumberDrag?.({input,grip:caption,step,...(quality?{snap:value=>{const width=qualityStep(key,readLighting());return Math.max(width,Math.round(value/width)*width);}}:{})});cleanups.push(()=>{binding.dispose();drag?.dispose?.();});
  }
 }
 light.panel.append(lightQuality,lightNote,lightStatus,lightError,useScene);

 const basis=create('select'),basisRow=row('Horizontal axis',basis);
 for(const [value,label] of [['lifetime','Lifetime'],['mixing','Fuel consumed'],['heat','Carried heat']]){const option=create('option',label);option.value=value;basis.append(option);}
 const heatMax=create('input'),heatRow=row('Heat at right edge',heatMax);
 heatMax.type='number';heatMax.min='0';heatMax.step='any';
 const basisNote=create('p'),curveError=create('p');curveError.setAttribute('role','alert');curveError.style.color='#ffc181';curveError.hidden=true;
 const smokeFields=create('fieldset'),smokeInputs=[],smokeStatus=create('p');
 smokeFields.style.cssText='margin:10px 0 16px;padding:3px 10px 8px;min-width:0;border:1px solid #506171;border-radius:5px';
 smokeStatus.style.cssText='color:#b4cddd;margin:.5em 0';smokeStatus.setAttribute('role','status');
 smokeFields.append(create('legend','Drifting smoke footprint'),smokeStatus);
 let syncInspector=()=>{};
 if(setCarrierView){
  const mode=create('select'),strip=create('div'),note=create('div'),gridKey=create('div');
  for(const [i,name] of ['Normal optical','Carried heat','Smoke arrivals'].entries()){
   const option=create('option',name);option.value=String(i);mode.append(option);
  }
  const choose=value=>{try{setCarrierView(value);curveError.hidden=true;}catch(e){curveFailed(e);}syncInspector();};
  mode.addEventListener('change',()=>choose(Number(mode.value)));
  note.style.cssText='font-size:12px;line-height:1.45;color:#b4cddd';
  strip.style.cssText='margin:6px 2.42%;gap:2px;grid-template-columns:repeat(5,1fr)';
  const bands=HEAT_BANDS.map((color,i)=>{
   const button=create('button');button.type='button';
   button.style.cssText='min-width:0;height:25px;padding:0;border:0;background:'+color+';color:'+(i<2?'#fff':'#101820')+';font:bold 11px ui-monospace,monospace';
   button.addEventListener('click',()=>choose(readCarrierView()===i+3?1:i+3));
   strip.append(button);return button;
  });
  for(const [name,color] of [['New soot',SOOT_PING],['Heat only',HEAT_PING],['Stored soot','#7bcbef']]){
   const item=create('span','● '+name);item.style.color=color;gridKey.append(item);
  }
  gridKey.style.cssText='font-size:12px;justify-content:space-between;margin:6px 0';
  coverageBody.append(row('Particle view',mode).label,strip,gridKey,note);
  let lastKey='';
  syncInspector=()=>{
   const view=readCarrierView(),grid=view===2?readSmokeGrid():null,axis=current();
   const key=[view,grid?.transferring,axis.heatMax,axis.basis].join('/');
   mode.value=String(view>=3?1:view);
   if(key===lastKey)return;
   lastKey=key;
   strip.style.display=view===1||view>=3?'grid':'none';
   gridKey.style.display=view===2&&grid?'flex':'none';
   const value=i=>String(Number((axis.heatMax*i/5).toPrecision(3)));
   bands.forEach((button,i)=>{
    button.textContent=i===4?'>'+value(i):'≤'+value(i+1);
    button.title='Isolate heat '+(i?'above '+value(i):'from zero')+(i===4?'':' through '+value(i+1));
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-pressed',String(view===i+3));
    button.style.outline=view===i+3?'2px solid white':'';
    button.style.opacity=view>=3&&view!==i+3?'.54':'1';
   });
   note.textContent=view===0?'':view===2?(!grid?'No persistent grid. Enable Transfer spent smoke.':
     (grid.transferring?'Pings mark cells receiving material in the last step. Pause to hold them.':'Intake is off. Stored soot still drifts.')+
     ' Blue shows peak stored soot per pixel, half bright at 0.01.'):
     (view>=3?'One band. Click it again for all. ':'Hottest center per pixel. Waiting air is hidden. Click a band to isolate it. ')+
     (axis.basis==='heat'?'Colors follow the heat axis.':'Heat range 0–'+value(5)+'. Choose Carried heat on the horizontal axis to align the curves.');
  };
 }
 coverageBody.append(curveError,basisRow.label,heatRow.label,basisNote,create('p','Grab a point to move it, or click the graph to add one. Use Delete or Remove point to remove a selected interior point. 1× keeps the existing value.'));

 let draft=null,pending=0,gesture=null;
 const curveFailed=e=>{curveError.textContent=e.message;curveError.hidden=false;};
 function beginCurve(label){
  if(gesture)return false;
  try{gesture={before:coverageHistory.begin(label)};curveError.hidden=true;return true;}
  catch(e){curveFailed(e);return false;}
 }
 function flushCurve(){
  if(pending)win.cancelAnimationFrame(pending);pending=0;
  if(!draft)return;
  const next=draft;draft=null;
  coverageHistory.preview({coverage:next});
 }
 function finishCurve(accept){
  if(!gesture)return false;
  const {before}=gesture;gesture=null;
  try{
   if(accept){
    flushCurve();
    coverageHistory.finish(true,before);
   }else{
    if(pending)win.cancelAnimationFrame(pending);pending=0;draft=null;
    coverageHistory.finish(false,before);
   }
  }catch(e){
   coverageHistory.finish(false,before);
   curveFailed(e);
  }
  redraw();return true;
 }
 function edit(next){
  draft=next;if(!pending)pending=win.requestAnimationFrame(()=>{pending=0;try{flushCurve();}catch(e){finishCurve(false);curveFailed(e);}});redraw();
 }
 function oneEdit(next,label){if(!beginCurve(label))return false;draft=next;return finishCurve(true);}
 basis.addEventListener('change',()=>{if(!oneEdit({...current(),basis:basis.value},'Change particle coverage axis'))redraw();});
 const numericHistory=new Map();
 const historyKey=event=>{
  if(!edits||!coverageBody.contains(event.target)||!(event.metaKey||event.ctrlKey)||event.altKey||event.key.toLowerCase()!=='z')return;
  const number=numericHistory.get(event.target);
  if(!number&&event.target.closest?.('input,textarea,[contenteditable]'))return;
  event.preventDefault();event.stopPropagation();
  const refresh=()=>{if(number){const value=number.read();event.target.value=Number.isFinite(value)?String(value):'';}sync(true);};
  if(number?.binding.discardPending()||number?.cancel()){refresh();return;}
  if(finishCurve(false))return;
  try{const result=event.shiftKey?edits.redo():edits.undo();if(result&&typeof result.then==='function')result.then(refresh,curveFailed);else refresh();}
  catch(e){curveFailed(e);}
 };
 win.addEventListener('keydown',historyKey,true);
 const current=()=>draft??readCoverage();
 function bindCoverageNumber(input,caption,step,read,patch,label){
  let scrub=null;
  const cancel=()=>{if(!scrub)return false;const before=scrub;scrub=null;coverageHistory.finish(false,before);return true;};
  const binding=bindParticleNumber({input,read,apply:v=>{
   if(gesture)finishCurve(true);
   if(input.classList.contains('scrubbing')){
    scrub??=coverageHistory.begin('Edit '+label.toLowerCase());
    try{coverageHistory.preview(patch(v));}catch(e){cancel();throw e;}
   }else{
    const before=coverageHistory.begin('Edit '+label.toLowerCase());
    try{coverageHistory.preview(patch(v));coverageHistory.finish(true,before);}
    catch(e){coverageHistory.finish(false,before);throw e;}
   }
   sync(true);
  },onError:curveFailed,onAccepted:()=>{curveError.hidden=true;},typedCommit:'finish'});
  numericHistory.set(input,{binding,read,cancel});
  input.addEventListener('pointercancel',cancel);
  const drag=controls.installNumberDrag?.({input,grip:caption,step,onEnd:()=>{
   if(scrub){const before=scrub;scrub=null;try{coverageHistory.finish(true,before);}catch(e){coverageHistory.finish(false,before);curveFailed(e);}}
   sync(true);
  }});
  cleanups.push(()=>{cancel();numericHistory.delete(input);input.removeEventListener('pointercancel',cancel);binding.dispose();drag?.dispose?.();});
 }
 bindCoverageNumber(heatMax,heatRow.caption,.01,()=>current().heatMax,value=>({coverage:{...readCoverage(),heatMax:value}}),'Heat at right edge');
 const supportFields=[];
 for(const [key,name,step] of [['pixelFloor','Pixel floor',.05],['maxFootprint','Footprint ceiling (px)',.25]]){
  const input=create('input');input.type='number';input.min='0';input.step=String(step);
  const {label,caption}=row(name,input);coverageBody.append(label);supportFields.push({key,input});
  bindCoverageNumber(input,caption,step,()=>readSupport()[key],v=>({[key]:v}),name);
 }
 const supportNote=create('p','Floor and ceiling apply at 1× particle scale. Zero removes the ceiling.');supportNote.style.cssText='color:#b4cddd';coverageBody.append(supportNote);
 for(const [key,name,min,step,title] of [
  ['radius','Smoke radius multiplier',1,.1,'1× off. A larger footprint spreads the same optical weight.'],
  ['minExtinction','Minimum extinction',0,.05,'Local extinction before parcel weight. Growth eases in between this value and twice it.'],
  ['maxEmission','Maximum intrinsic emission',0,.25,'Growth eases out from half this value to this value, before display gain and incident light. Zero disables growth.'],
  ['ageStart','Start age (reaction steps)',0,1,'Age only opens the ramp. The carrier must still meet both optical thresholds.'],
  ['ageRamp','Age ramp (reaction steps)',0,1,'Time from the start age to full growth for eligible smoke.'],
  ['maxFootprint','Smoke footprint ceiling (px)',0,.25,'Can extend the ordinary ceiling for eligible smoke. Zero uses the ordinary ceiling.'],
 ]){
  const input=create('input');input.type='number';input.min=String(min);input.step=String(step);input.title=title;
  const {label,caption}=row(name,input);caption.title=title;smokeFields.append(label);smokeInputs.push({key,input});
  bindCoverageNumber(input,caption,step,()=>current().smoke[key],value=>{const coverage=readCoverage();return {coverage:{...coverage,smoke:{...coverage.smoke,[key]:value}}};},name);
 }
 // Start at the saved transfer heat and finish halfway to cold.
 const initialGrid=()=>{
  const edge=Math.fround(Math.min(1,readHandoff().smokeHandoffHeat/current().heatMax))||.2;
  return [[0,1],...(Math.fround(edge/2)>0?[[edge/2,1]]:[]),...(edge<1?[[edge,0]]:[]),[1,0]];
 };
 const editors=[];
 let syncHandoff=()=>{},showGridTransfer;
 for(const [kind,title,note,color] of [
  ['scale','Scale after ceiling','Spread the same weight over a larger or smaller area. Multiplies Particle scale.','#f9b167'],
  ['thickness','Thickness · Z','Multiply only the local Z radius before projection. 1× keeps your authored thickness.','#75e0c8'],
  ['footprint','Footprint','Multiply radii before pixel limits. This also changes the optical amount transferred to smoke. Zero hides the carrier.','#e9a2b1'],
  ['opacity','Opacity','Multiply optical depth. Direct emission stays independent.','#8bd8f3'],
  ['gridTransfer','Smoke grid share','Cold on the left. Fresh fuel and air wait until they burn or carry soot that stops warming. At 50%, half the original weight moves in total. That share scatters light but loses its glow and cannot burn again.','#ffbe70']
 ]){
  const transfer=kind==='gridTransfer';
  if(transfer&&!readHandoff)continue;
  const positive=kind==='scale'||kind==='thickness';
  const readPoints=()=>transfer?(current().gridTransfer?.points??initialGrid()):current()[kind];
  const withPoints=points=>({...current(),[kind]:transfer?{enabled:true,points}:points});
  let body=coverageBody;
  if(transfer){
   const mode=create('select'),status=create('div');
   for(const [value,text] of [['thresholds','Thresholds + time'],['heat','Carried heat']]){
    const option=create('option',text);option.value=value;mode.append(option);
   }
   mode.addEventListener('change',()=>{
    const gridTransfer={enabled:mode.value==='heat',points:current().gridTransfer?.points??initialGrid()};
    if(!oneEdit({...current(),gridTransfer},'Change smoke grid transfer'))redraw();
   });
   body=create('div');
   coverageBody.append(row('Grid transfer',mode).label,status,body);
   showGridTransfer=()=>{
    if(cover.panel.hidden)cover.toggle();
    mode.scrollIntoView({block:'center'});mode.focus({preventScroll:true});
   };
   syncHandoff=()=>{
    const enabled=!!current().gridTransfer?.enabled;
    const selected=enabled?'heat':'thresholds';
    if(mode.value!==selected)mode.value=selected;
    if(body.hidden===enabled)body.hidden=!enabled;
    const active=!!readHandoff().smokeHandoff;
    const message=!active?'Intake off. Enable Transfer spent smoke to apply this rule.':
     enabled?'The heat curve replaces thresholds and duration.':'Using the limits under Persistent spent smoke.';
    if(status.textContent!==message){status.textContent=message;status.style.color=active?'#b4cddd':'#ffc181';}
   };
  }
  const label=create('strong',title),description=create('div',note),reset=create('button','Reset'),remove=create('button','Remove point'),chart=document.createElementNS(SVG,'svg');
  const line=document.createElementNS(SVG,'polyline'),grid=document.createElementNS(SVG,'path'),knots=document.createElementNS(SVG,'g');
  const top=create('div'),footer=create('div'),readout=create('span');
  reset.type=remove.type='button';reset.setAttribute('aria-label','Reset '+title.toLowerCase());remove.setAttribute('aria-label','Remove '+title.toLowerCase()+' point');top.style.cssText='display:flex;justify-content:space-between;align-items:center;gap:5px;margin-top:10px';label.style.marginRight='auto';
  description.style.cssText='color:#b4cddd;margin:3px 0';
  footer.style.cssText='display:flex;justify-content:space-between;color:#b4cddd;font-variant-numeric:tabular-nums';
  chart.setAttribute('viewBox','0 0 330 96');chart.setAttribute('preserveAspectRatio','none');chart.setAttribute('aria-label',title+' curve');chart.setAttribute('tabindex','0');
  chart.style.cssText='display:block;width:100%;height:100px;touch-action:none;background:#111a23;border:1px solid #506171;border-radius:5px;cursor:crosshair';
  grid.setAttribute('fill','none');grid.setAttribute('stroke','#354755');
  line.setAttribute('fill','none');line.setAttribute('stroke',color);line.setAttribute('stroke-width','2');
  const left=create('span'),right=create('span');
  chart.append(grid,line,knots);top.append(label,remove,reset);footer.append(left,readout,right);body.append(top,description,chart,footer);
  let chosen=null,hovered=null,drag=null,upper=2;
  const px=x=>8+314*x,py=(y,limit)=>88-80*y/limit;
  function draw(){
   if(transfer&&body.hidden)return;
   const points=readPoints();if(chosen>=points.length)chosen=null;
   remove.disabled=chosen===null||chosen===0||chosen===points.length-1;
   const limit=transfer?1:drag?.limit??Math.ceil(points.reduce((limit,p)=>Math.max(limit,p[1]),2));
   const heat=transfer||current().basis==='heat';
   if(setCarrierView&&heat){
    const colors=HEAT_BANDS.map((c,i)=>c+'55 '+(100*px(i/5)/330)+'% '+(100*px((i+1)/5)/330)+'%');
    chart.style.backgroundImage='linear-gradient(to right,'+colors.join(',')+')';
   }else chart.style.backgroundImage='';
   grid.setAttribute('d','M 8 8 V 88 H 322 M 8 '+py(transfer?.5:1,limit)+' H 322 M 165 8 V 88');
   line.setAttribute('points',points.map(([x,y])=>px(x)+','+py(y,limit)).join(' '));
   const nodes=points.map(([x,y],i)=>{const dot=document.createElementNS(SVG,'circle');
    dot.setAttribute('cx',px(x));dot.setAttribute('cy',py(y,limit));dot.setAttribute('r',i===chosen||i===hovered?5:3.8);
    dot.setAttribute('fill',i===chosen?'#fff':color);return dot;});
   knots.replaceChildren(...nodes);
   const scaleLabel=x=>heat?String(Number((x*current().heatMax).toPrecision(4))):Math.round(x*100)+'%';
   left.textContent=scaleLabel(0);right.textContent=scaleLabel(1);
   const amount=y=>transfer?Number((100*y).toFixed(1))+'%':Number(y.toFixed(2))+'×';
   readout.textContent=chosen===null?'0–'+amount(limit):scaleLabel(points[chosen][0])+' · '+amount(points[chosen][1]);
   upper=limit;
  }
  const coordinates=e=>{const r=chart.getBoundingClientRect();return [clamp(((e.clientX-r.left)/r.width*330-8)/314,0,1),clamp((88-(e.clientY-r.top)/r.height*96)/80,0,1)*(drag?.limit??upper)];};
  const hit=e=>{
   const box=chart.getBoundingClientRect();let nearest=null,best=12;
   readPoints().forEach(([x,y],i)=>{
    const distance=Math.hypot(e.clientX-box.left-px(x)*box.width/330,e.clientY-box.top-py(y,upper)*box.height/96);
    if(distance<best){best=distance;nearest=i;}
   });
   return nearest;
  };
  const showHit=next=>{chart.style.cursor=drag&&gesture?'grabbing':next===null?'crosshair':'grab';if(hovered!==next){hovered=next;draw();}};
  const removePoint=()=>{
   if(remove.disabled)return;
   const points=readPoints().map(point=>[...point]);points.splice(chosen,1);chosen=null;oneEdit(withPoints(points),'Remove '+title.toLowerCase()+' point');
  };
  remove.addEventListener('click',removePoint);
  chart.addEventListener('pointerdown',e=>{
   if(e.button!==0||drag)return;
   const [x,y]=coordinates(e),points=readPoints().map(point=>[...point]),near=hit(e);
   const i=points.findIndex(([xx])=>xx>x),insert=near===null&&i>0&&Math.fround(x)>points[i-1][0]&&Math.fround(x)<points[i][0];
   if(positive&&insert&&y===0)return;
   if(!beginCurve((insert?'Add ':'Move ')+title.toLowerCase()+' point'))return;
   chosen=near??(insert?i:x<.5?0:points.length-1);
   if(insert)points.splice(i,0,[x,y]);
   const [startX,startY]=points[chosen];
   drag={id:e.pointerId,limit:upper,offset:[startX-x,startY-y]};
   chart.focus({preventScroll:true});chart.setPointerCapture(e.pointerId);showHit(chosen);
   if(insert)edit(withPoints(points));else draw();
  });
  chart.addEventListener('pointermove',e=>{
   if(!drag){showHit(hit(e));return;}
   if(drag.id!==e.pointerId||chosen===null||!gesture)return;
   const [a,b]=coordinates(e),points=readPoints().map(point=>[...point]),point=points[chosen];
   const x=clamp(a+drag.offset[0],0,1),y=clamp(b+drag.offset[1],0,drag.limit);
   if(chosen>0&&chosen<points.length-1){const lo=points[chosen-1][0],hi=points[chosen+1][0],t=Math.fround(clamp(x,lo,hi));if(t>lo&&t<hi)point[0]=t;}
   if(positive&&y===0)return;
   point[1]=y;edit(withPoints(points));
  });
  const finishPointer=(e,accept)=>{if(drag?.id!==e.pointerId)return;drag=null;finishCurve(accept);showHit(accept?hit(e):null);};
  chart.addEventListener('pointerup',e=>finishPointer(e,true));
  chart.addEventListener('pointercancel',e=>finishPointer(e,false));
  chart.addEventListener('lostpointercapture',e=>finishPointer(e,false));
  chart.addEventListener('pointerleave',()=>{if(!drag)showHit(null);});
  chart.addEventListener('keydown',e=>{
   if(!['Delete','Backspace','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
   e.preventDefault();e.stopPropagation();
   const points=readPoints().map(point=>[...point]);
   if(chosen===null){chosen=0;draw();return;}
   if(e.key==='Delete'||e.key==='Backspace'){removePoint();return;}
   if(e.key==='ArrowLeft'||e.key==='ArrowRight'){chosen=clamp(chosen+(e.key==='ArrowLeft'?-1:1),0,points.length-1);draw();return;}
   if(positive&&e.key==='ArrowDown'&&points[chosen][1]<=Math.fround(.05))return;
   points[chosen][1]=clamp(points[chosen][1]+(e.key==='ArrowUp'?.05:-.05),0,transfer?1:Infinity);oneEdit(withPoints(points),'Move '+title.toLowerCase()+' point');
  });
  reset.addEventListener('click',()=>{chosen=null;oneEdit(withPoints(transfer?initialGrid():[[0,1],[1,1]]),'Reset '+title.toLowerCase()+' curve');});
  editors.push(draw);
 }
 coverageBody.append(smokeFields);
 function redraw(){
  syncInspector();
  basis.value=current().basis;
  syncHandoff();
  heatRow.label.hidden=basis.value!=='heat'&&!current().gridTransfer?.enabled;
  heatRow.label.style.display=heatRow.label.hidden?'none':'grid';
  if(document.activeElement!==heatMax&&!heatMax.classList.contains('scrubbing'))heatMax.value=String(Number(current().heatMax.toPrecision(7)));
  basisNote.textContent=basis.value==='heat'?'Cold on the left, hot on the right. Cooling moves left. Reheating reverses optical changes only. Higher heat holds the right endpoint.':basis.value==='mixing'?'Fuel consumed relative to birth. Fuel gained through exchange can move a carrier backward on this curve. Carriers born without fuel use lifetime.':'Uses the survival clock or an earlier maximum age. With neither set, carriers stay at the left endpoint.';
  editors.forEach(draw=>draw());
 }
 let last=0,lastCoverage=null,lastSupport='';
 function sync(force=false,search=false){
  if(search||!cover.panel.hidden||(inline&&(force||inline.isConnected&&inline.open&&!inline.closest('[hidden]')))){
   syncInspector();
   const coverage=readCoverage(),changed=lastCoverage!==coverage;
   if(changed){lastCoverage=coverage;redraw();}else if(readHandoff)syncHandoff();
   const smokeAvailable=readSmokeAvailable(),smokeNote=smokeAvailable?'Strong extinction and weak emission. Age eases in the spread. 1× off.':'Available with emitter births in the normal optical view.';
   smokeFields.disabled=!smokeAvailable;
   if(smokeStatus.textContent!==smokeNote)smokeStatus.textContent=smokeNote;
   if(force||changed)for(const {key,input} of smokeInputs)if(document.activeElement!==input&&!input.classList.contains('scrubbing'))input.value=String(coverage.smoke[key]);
   const support=readSupport(),key=JSON.stringify(support);
   if(force||key!==lastSupport){lastSupport=key;for(const {key,input} of supportFields)if(document.activeElement!==input&&!input.classList.contains('scrubbing'))input.value=String(support[key]);}
  }
  const pyramidOpen=Boolean(inlinePyramid&&(force||(inlinePyramid.isConnected&&inlinePyramid.open&&!inlinePyramid.closest('[hidden]'))));
  if((light.panel.hidden&&!pyramidOpen&&!search)||pendingLighting||pendingPyramid||(!force&&performance.now()-last<250))return;
  last=performance.now();
  let pyramidSupersedes=false;
  if(readPyramidLight&&pyramidFieldGroups.length){
   const pyrState=readPyramidLight(),ps=pyrState?.settings,pr=pyrState?.receipt;
   pyramidSupersedes=Boolean(ps?.distributedLightEnabled&&pr?.reason!=='superseded-by-packet-lighting');
   const statusTxt=!ps?'Pyramid distributed lighting unavailable.':distributedLightStatus(pr);
   for(const {fields,statusEl} of pyramidFieldGroups){
    for(const {key,input} of fields){
     input.disabled=!ps||distributedLightInactive(ps,key);
     if(!ps)continue;
     if(input.type==='checkbox')input.checked=Boolean(ps[key]);
     else if(document.activeElement!==input&&!input.classList.contains('scrubbing'))input.value=String(ps[key]);
    }
    if(statusEl.textContent!==statusTxt)statusEl.textContent=statusTxt;
   }
  }
  const s=readLighting(),v=liveValues(s);
  useScene.hidden=pyramidSupersedes||(!s?.requested&&!s?.restoreError);
  for(const {key,input} of lightFields){
   input.disabled=pyramidSupersedes||!s||(key!=='enabled'&&v.enabled===false);
   if(gridWidth(key)){const step=String(qualityStep(key,s));if(input.step!==step)input.min=input.step=step;}
   if(input.type==='checkbox')input.checked=Boolean(v[key]);
   else if(document.activeElement!==input&&!input.classList.contains('scrubbing'))input.value=Number.isFinite(v[key])?String(v[key]):'';
  }
  const effective=!pyramidSupersedes?(s?.applied??(!s?.requested?s?.native:null)):null;
  const quality=effective?'Field · '+effective.directions+' directions · receiver '+effective.volumeGrid+' · transport '+(effective.sourceDimensions?.join('×')??effective.sourceGrid):'';
  lightQuality.hidden=!quality;
  if(lightQuality.textContent!==quality)lightQuality.textContent=quality;
  const status=pyramidSupersedes?'Superseded while Pyramid distributed lighting is active (fire + HDRI only; punctual scene lamps do not light smoke).':
    !s?'This scene does not have the shared hybrid lighting route.':
    s.restoreError?'Saved lighting settings were not applied to this scene: '+s.restoreError:s.error?'Lighting edit unavailable: '+s.error+(s.applied?' · holding the previous field.':''):s.requested?.enabled===false?'Distributed lighting is off. Turn it on to adjust light gain and refresh settings.':
    !s.requested?'Using scene defaults · edits enable paced refresh.':
    s.applied?(Object.entries(s.requested).every(([k,value])=>s.applied[k]===value)?'Holding the field':'Settings queued · holding the previous field')+' from source frame '+s.applied.frame+'.':'Waiting for the next lighting refresh.';
  if(lightStatus.textContent!==status)lightStatus.textContent=status;
 }
 redraw();
 if(inline||inlinePyramid)sync(true);
 return {sync,showGridTransfer,searchPanels:[{...light,root:light.panel},{...cover,root:coverageBody}],dispose(){
  finishCurve(false);document.removeEventListener('keydown',keyHandler,true);win.removeEventListener('keydown',historyKey,true);
  cleanups.forEach(fn=>fn());light.panel.remove();cover.panel.remove();inline?.remove();inlinePyramid?.remove();style.remove();
 }};
}
