import {WORLD_CALIBRATION_FIELDS,SIMULATION_LEVER_FIELDS} from './volume-world-calibration.mjs';
import {volumeControlTooltip,INTERMEDIATE_GRID_MODE_DESCRIPTIONS} from './volume-control-descriptions.mjs';
import {installRelativeNumberDrag} from './scene-control-history.mjs';
import {GRID_TUNING_GROUPS,GRID_TUNING_FIELDS,gridTuningSummary,intermediateCoverageChoices} from './volume-grid-tuning.mjs';

export function createGridTuningInspector({document,host,read,validate,apply,live,calibration,bindLiveField,installNumberDrag=installRelativeNumberDrag,idPrefix='',onOpen=null,iterationsOnApply=false,isEnabled=()=>true}) {
 const element=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
 const root=element('section','flame-grid-tuning');root.id='flame-grid-tuning';
 const openButton=element('button','btn','Edit simulation grids · Alt G');openButton.type='button';openButton.id='grid-tuning-open';root.append(openButton);host.prepend(root);
 // Keep the editor in the document while switching Material/Flow/Quality tabs.
 const panel=element('section','grid-editor');panel.id='grid-tuning-editor';panel.hidden=true;panel.setAttribute('role','dialog');panel.setAttribute('aria-label','Simulation grids');
 const toolbar=element('div','grid-editor-toolbar');toolbar.append(element('strong',null,'Simulation grids'));
 const applyButton=element('button','btn','Apply · ⌘/Ctrl Enter');applyButton.type='button';applyButton.id='grid-tuning-apply';
 const reset=element('button','btn','Discard draft');reset.type='button';reset.id='grid-tuning-reset';
 const close=element('button','btn','Close · Esc');close.type='button';close.id='grid-tuning-close';toolbar.append(applyButton,reset,close);panel.append(toolbar);
 const status=element('p','grid-editor-status');status.id='grid-tuning-status';status.setAttribute('role','status');panel.append(status);
 const intro=element('p','flame-scope',iterationsOnApply?'Edit the grid dimensions and pressure iterations together, then Apply.':'Material holds detail; velocity carries motion; pressure corrects flow. Cell counts grow cubically. Apply dimension changes together; iterations update live.');panel.append(intro);
 let syncCalibration=()=>{},calibrationDrag=null,calibrationHistory=null;
 if(calibration){
  const area=element('div','grid-editor-calibration'),toggle=element('select','transform-input'),width=element('input','transform-input'),capture=element('button','btn','Use current tuning as reference'),description=element('p','flame-scope');
  toggle.id='grid-calibration-mode';toggle.setAttribute('aria-label','Simulation calibration');
  for(const [value,label] of [['legacy','Legacy cell scale'],['world','Independent world scale']]){const o=element('option',null,label);o.value=value;toggle.append(o);}
  toggle.title=WORLD_CALIBRATION_FIELDS[0].description;
  width.id='grid-calibration-width';width.type='number';width.step='any';width.min='0';width.setAttribute('aria-label','Simulation world scale');width.title=WORLD_CALIBRATION_FIELDS[1].description;
  capture.type='button';capture.id='grid-calibration-capture';capture.title='Keep the current force, source and mixing tuning as the reference, enable compensation, and save its material and velocity cell counts. Later grid changes keep that reference.';
  const row=element('label','grid-editor-shape');row.append(element('span',null,'Simulation world scale'),toggle,width,capture);
  const leverRow=element('div','grid-editor-shape');leverRow.id='grid-calibration-levers';
  const leverSelects=new Map();
  for(const f of SIMULATION_LEVER_FIELDS){
   const s=element('select','transform-input');s.id=`grid-lever-${f.key}`;s.dataset.controlId=f.id;s.setAttribute('aria-label',f.label);s.title=f.description;
   for(const [val,lbl] of [['on',`${f.label}: On`],['off',`${f.label}: Off`]]){const o=element('option',null,lbl);o.value=val;s.append(o);}
   s.addEventListener('change',()=>act(()=>calibration.set({[f.key]:s.value})));
   leverSelects.set(f.key,s);leverRow.append(s);
  }
  area.append(row,leverRow,description);panel.append(area);
  const act=fn=>{try{fn();syncCalibration();}catch(e){status.textContent=e.message;}};
  toggle.addEventListener('change',()=>act(()=>toggle.value==='world'&&read().calibrationMode!=='world'?calibration.capture():calibration.set({calibrationMode:toggle.value})));
  width.addEventListener('input',()=>{if(width.value!==''&&Number(width.value)>0&&Number(width.value)<Infinity)act(()=>calibration.set({simulationWorldScale:Number(width.value)},{preview:true}));});
  capture.onclick=()=>act(()=>calibration.capture());
  syncCalibration=()=>{const c=read();if(document.activeElement!==toggle)toggle.value=c.calibrationMode??'legacy';if(document.activeElement!==width)width.value=String(c.simulationWorldScale??2);width.disabled=c.calibrationMode!=='world';for(const f of SIMULATION_LEVER_FIELDS){const s=leverSelects.get(f.key);if(s&&document.activeElement!==s)s.value=String(c[f.key]??f.value);}description.textContent=c.calibrationMode==='world'?`World calibration · reference material ${c.calibrationMaterialCells}, velocity ${c.calibrationVelocityCells}. Coverage and grid detail do not redefine this scale. Coarser grids still lose motion and mixing detail; an inlet thinner than a velocity cell can also transfer less momentum.`:'Legacy tuning follows cell size. Use current tuning as reference to try independent world scale without changing its starting coefficients.';};
  calibrationDrag=installNumberDrag({input:width,grip:width,step:.01});
  calibrationHistory=bindLiveField?.(width,'Tune simulation world scale');
  width.title=WORLD_CALIBRATION_FIELDS[1].description+' Drag to adjust; click to type.';
 }
 const fields=new Map(),summaries=new Map();let baseline=null,draft=null,dirty=false,applying=false,selected='Fine',layer='material',lastPreview='',physicalReach=0;
 const pick=c=>Object.fromEntries(GRID_TUNING_FIELDS.map(([key])=>[key,c[key]??(key==='worldSmokeJoin'?'prescribed-flow':undefined)]));
 const signature=c=>JSON.stringify(pick(c));
 function field(key,label){
  const id=GRID_TUNING_FIELDS.find(f=>f[0]===key)?.[1];const input=element(['worldSmoke','worldSmokeIntermediate','worldSmokeJoin'].includes(key)?'select':'input','transform-input');input.id=`grid-draft-${key}`;input.setAttribute('aria-label',label);
  if(input.tagName==='SELECT')for(const option of document.getElementById(id)?.options||[]){const clone=option.cloneNode(true);clone.title=key==='worldSmokeIntermediate'?INTERMEDIATE_GRID_MODE_DESCRIPTIONS[clone.value]:clone.textContent;clone.textContent=({off:'Off',on:key==='worldSmoke'?'On':'Flow bridge',fields:'Own fields'})[clone.value]??clone.textContent;input.append(clone);}
  else {input.type='number';input.step=['intermediateExtent','worldSmokeExtent','worldSmokeTransition','gridHeightRatio'].includes(key)?'any':'1';input.min=['fineVelocity','finePressure','worldSmokePressure','worldSmokeTransition'].includes(key)||key.endsWith('Iterations')?'0':key==='resolution'?'4':key==='gridHeightRatio'?'1':key.endsWith('Extent')?'1.000000001':'2';}
  if(key.endsWith('Iterations')){const source=document.getElementById(id);if(source?.min!==undefined&&source.min!=='')input.min=source.min;if(source?.max!==undefined&&source.max!=='')input.max=source.max;}
  input.title=key==='worldSmokeJoin'?'Preserve Fine velocity through the surrounding pressure solve, or compare the previous projected donor.':key==='worldSmokeIntermediate'?volumeControlTooltip(id):['fineVelocity','finePressure','worldSmokePressure'].includes(key)?'Cells across the region; 0 follows the parent grid. Ratios need not be integers.':key.endsWith('Iterations')?'Pressure correction sweeps per simulation step.':'Cells across the region; independent of the other resolutions.';
  input.addEventListener(input.tagName==='SELECT'?'change':'input',()=>{
   const value=Number(input.value);
   if(key.endsWith('Iterations')&&live&&input.value!==''&&Number.isSafeInteger(value)&&value>=Number(input.min||0)&&(input.max===undefined||input.max===''||value<=Number(input.max))){
    applying=true;try{live(key,value);baseline[key]=value;draft[key]=value;dirty=signature(draft)!==signature(baseline);}catch(e){input.value=String(read()[key]);status.textContent=e.message;return;}finally{applying=false;}refresh();return;
   }
   const previous={...read(),...draft};
   draft[key]=input.value===''?NaN:['worldSmoke','worldSmokeIntermediate','worldSmokeJoin'].includes(key)?input.value:Number(input.value);
   if(['worldSmokeFlow','worldSmokeExtent'].includes(key)&&Number.isFinite(draft[key])&&draft[key]>0){const next={...previous,...draft};draft.worldSmokeTransition=physicalReach*Number(next.worldSmokeFlow)/Number(next.worldSmokeExtent);}
   dirty=true;refresh();
  });fields.set(key,input);return input;
 }
 const shape=element('label','grid-editor-shape');shape.append(element('span',null,'Fine height / width'),field('gridHeightRatio','Fine height / width'));panel.append(shape);
 const table=element('table','grid-editor-table');const head=element('thead'),headRow=element('tr');
 for(const name of ['Region','Coverage × Fine','Material','Velocity','Pressure',iterationsOnApply?'Iterations':'Iterations · live'])headRow.append(element('th',null,name));head.append(headRow);table.append(head);
 const body=element('tbody');
 const keys=[['resolution','fineVelocity','finePressure','pressureSolverIterations'],['intermediateMaterial','intermediateFlow','intermediatePressure','intermediateIterations'],['worldSmokeMaterial','worldSmokeFlow','worldSmokePressure','worldSmokeIterations']];
 for(const [i,group] of GRID_TUNING_GROUPS.entries()){
  const name=group.name.split(' ·')[0],row=element('tr');row.dataset.region=name;
  const label=element('td');const selectRegion=element('button','grid-region',name);selectRegion.type='button';selectRegion.onclick=()=>{selected=name;lastPreview='';refresh();};label.append(selectRegion);
  if(i>0)label.append(field(i===1?'worldSmokeIntermediate':'worldSmoke',`${name} mode`));row.append(label);
  const coverage=element('td');coverage.append(i===0?element('span',null,'1×'):field(i===1?'intermediateExtent':'worldSmokeExtent',`${name} coverage / Fine width`));row.append(coverage);
  for(const [j,key] of keys[i].entries()){const td=element('td');td.append(field(key,`${name}: ${['Material','Velocity','Pressure','Pressure iterations'][j]}`));row.append(td);}
  body.append(row);
 }table.append(body);panel.append(table);
 const collar=element('label','grid-editor-shape');const reach=element('input','transform-input');reach.id='grid-draft-collarReach';reach.type='number';reach.min='0';reach.step='any';reach.setAttribute('aria-label','World momentum collar reach / Fine width');
 const collarReadout=element('span','flame-scope');collar.append(element('span',null,'World momentum reach / Fine width'),reach,collarReadout);panel.append(collar);
 reach.addEventListener('input',()=>{const c={...read(),...draft};physicalReach=reach.value===''?NaN:Number(reach.value);draft.worldSmokeTransition=physicalReach*Number(c.worldSmokeFlow)/Number(c.worldSmokeExtent);dirty=true;refresh();});
 const joinRow=element('label','grid-editor-shape');joinRow.append(element('span',null,'Fine / surrounding box join'),field('worldSmokeJoin','Box join'));panel.append(joinRow);
 const fit=element('button','btn');fit.type='button';fit.id='grid-tuning-fit';panel.append(fit);
 const previewControls=element('div','grid-editor-preview-controls');previewControls.append(element('span',null,'Front view · select a region above'));
 const mode=element('select','transform-input');mode.setAttribute('aria-label','Preview lattice');for(const value of ['material','velocity','pressure']){const o=element('option',null,value[0].toUpperCase()+value.slice(1));o.value=value;mode.append(o);}mode.value=layer;mode.addEventListener('change',()=>{layer=mode.value;lastPreview='';refresh();});previewControls.append(mode);panel.append(previewControls);
 const canvas=element('canvas','grid-editor-preview');canvas.width=720;canvas.height=240;canvas.setAttribute('aria-label','Orthographic region coverage and selected cell spacing');panel.append(canvas);
 const details=element('details','grid-editor-details');details.append(element('summary',null,'Dimensions and estimated work'));
 for(const name of ['Fine','Intermediate','World']){const out=element('p','flame-grid-summary');summaries.set(name,out);details.append(out);}panel.append(details);
 panel.append(element('p','flame-scope','Dimension changes restart affected fields. Iteration changes keep the field. Escape closes this editor and retains the draft. Zero velocity/pressure follows its parent.'));
 (document.body||root).append(panel);
 const bindings=calibrationHistory?[calibrationHistory]:[];for(const [key,input] of fields){if(input.tagName==='INPUT'){bindings.push(installNumberDrag({input,grip:input,step:Number(input.step)||.01}));if(key.endsWith('Iterations')&&bindLiveField)bindings.push(bindLiveField(input));}}bindings.push(installNumberDrag({input:reach,grip:reach,step:.01}));
 function draw(plan){
  const key=JSON.stringify([plan?.rows.map(r=>[r.name,r.materialDims,r.flowDims,r.pressureDims,r.min,r.max]),selected,layer]);if(key===lastPreview)return;lastPreview=key;
  const ctx=canvas.getContext?.('2d');if(!ctx)return;ctx.clearRect(0,0,720,240);ctx.fillStyle='#11191e';ctx.fillRect(0,0,720,240);if(!plan)return;
  const rows=plan.rows.map(r=>({...r,min:r.min||[-1,-1,-1],max:r.max||[1,2*plan.shape.ratio-1,1]}));const extent=Math.max(...rows.map(r=>r.max[0])),lo=Math.min(...rows.map(r=>r.min[1])),hi=Math.max(...rows.map(r=>r.max[1]));const scale=Math.min(650/(2*extent),190/(hi-lo));const px=x=>360+x*scale,py=y=>212-(y-lo)*scale;
  const colors={Fine:'#f1cc8f',Intermediate:'#8bcbb6',World:'#91b6df'};
  for(const r of [...rows].reverse()){
   const x=px(r.min[0]),y=py(r.max[1]),w=(r.max[0]-r.min[0])*scale,h=(r.max[1]-r.min[1])*scale;ctx.strokeStyle=colors[r.name];ctx.lineWidth=r.name===selected?2:1;ctx.strokeRect(x,y,w,h);
   if(r.name===selected){const d=layer==='material'?r.materialDims:layer==='velocity'?r.flowDims:r.pressureDims;if(d){ctx.save();ctx.globalAlpha=.25;ctx.beginPath();for(let i=1;i<d[0];i++){const p=x+w*i/d[0];ctx.moveTo(p,y);ctx.lineTo(p,y+h);}for(let i=1;i<d[1];i++){const p=y+h*i/d[1];ctx.moveTo(x,p);ctx.lineTo(x+w,p);}ctx.stroke();ctx.restore();}}
   ctx.fillStyle=colors[r.name];ctx.font='12px system-ui';ctx.fillText(r.name,x+5,y+14);
  }
  ctx.fillStyle='#cbd6df';ctx.fillText(`${selected} · ${layer} spacing · draft coverage`,14,232);
 }
 function refresh(){
  syncCalibration();
  const current=read(),candidate={...current,...draft};let plan,error;
  try{
   for(const [key,input] of fields)if(key.endsWith('Iterations')&&candidate[key]!==undefined&&(!key.startsWith('worldSmoke')||candidate.worldSmoke==='on')&&(!key.startsWith('intermediate')||candidate.worldSmoke==='on'&&candidate.worldSmokeIntermediate==='fields')){const v=Number(candidate[key]);if(v<Number(input.min||0)||(input.max!==undefined&&input.max!==''&&v>Number(input.max)))throw Error(`${key} must be between ${input.min||0} and ${input.max||'the supported maximum'}`);}
   plan=validate(candidate);
  }catch(e){error=e.message;}
  const stale=dirty&&signature(current)!==signature(baseline);
  for(const [key,input] of fields){
   const independent=candidate.worldSmoke==='on'&&candidate.worldSmokeIntermediate==='fields';input.disabled=key.startsWith('intermediate')&&!independent||key.startsWith('worldSmoke')&&key!=='worldSmoke'&&candidate.worldSmoke!=='on';
   if(document.activeElement!==input)input.value=String(draft[key]??'');
  }
  reach.disabled=candidate.worldSmoke!=='on';if(document.activeElement!==reach)reach.value=String(physicalReach);
  collarReadout.textContent=`${Number(Number(candidate.worldSmokeTransition||0).toPrecision(4))} velocity cells · reach stays fixed when velocity detail changes`;
  const fits=error?.includes('tile')&&candidate.worldSmokeIntermediate==='fields'?intermediateCoverageChoices(candidate):[];const nearest=fits.sort((a,b)=>Math.abs(a-candidate.intermediateExtent)-Math.abs(b-candidate.intermediateExtent))[0];fit.hidden=nearest===undefined;fit.textContent=`Fit Intermediate coverage to ${Number(nearest?.toPrecision(5))}×`;fit.onclick=()=>{draft.intermediateExtent=nearest;dirty=true;refresh();};
  for(const [name,out] of summaries){const row=plan?.rows.find(r=>r.name===name);out.textContent=row?`${name}\n${gridTuningSummary(row,plan.fine.materialDims[0])}`:`${name}: ${error?'dimensions pending correction':'off'}`;}
  status.textContent=stale?'Applied grids changed elsewhere. Discard this draft to load them.':error?`${error}. Applied simulation retained.`:dirty?'Draft compatible · Apply to rebuild changed dimensions':'Applied grids';
  status.dataset.state=error||stale?'invalid':dirty?'draft':'applied';applyButton.disabled=!dirty||!!error||stale||applying;reset.disabled=!dirty;draw(plan);
 }
 function sync(){if(applying||panel.hidden)return;if(dirty&&baseline){const current=pick(read());for(const [key] of GRID_TUNING_FIELDS)if(key.endsWith('Iterations')&&current[key]!==baseline[key]){if(draft[key]===baseline[key])draft[key]=current[key];baseline[key]=current[key];}}if(!dirty){baseline=pick(read());draft={...baseline};physicalReach=Number(baseline.worldSmokeTransition??0)*Number(baseline.worldSmokeExtent??3)/Number(baseline.worldSmokeFlow??16);}refresh();}
 function open(){if(!isEnabled()||openButton.disabled)return false;panel.hidden=false;sync();fields.get('resolution').focus?.();}
 function hide(){for(const binding of bindings)binding.commit?.();panel.hidden=true;openButton.focus?.();}
 reset.onclick=()=>{dirty=false;for(const input of fields.values())if(document.activeElement===input)input.blur?.();sync();};
 applyButton.onclick=async()=>{
  if(applyButton.disabled)return;
  try{
   applying=true;applyButton.disabled=true;
   for(const field of [...fields.values(),reach,reset])field.disabled=true;
   const result=apply({...draft});
   if(result?.then)await result;
   dirty=false;
  }catch(error){
   applying=false;refresh();status.textContent=error.message+'. Draft retained.';return;
  }finally{applying=false;}
  sync();
 };
 const requestOpen=onOpen??open;
 openButton.onclick=requestOpen;close.onclick=hide;
 const keyboard=e=>{if(!isEnabled()&&panel.hidden)return;if(!e.repeat&&e.altKey&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey&&e.code==='KeyG'){e.preventDefault();requestOpen();}else if(!panel.hidden&&e.key==='Escape'){e.preventDefault();hide();}else if(!panel.hidden&&(e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();applyButton.onclick();}};
 document.addEventListener?.('keydown',keyboard);
 if(idPrefix){for(const parent of [root,panel]){if(parent.id)parent.id=idPrefix+parent.id;for(const node of parent.querySelectorAll?.('[id]')??[])node.id=idPrefix+node.id;}}
 sync();return {sync,root,open,close:hide,dispose(){calibrationDrag?.dispose?.();bindings.forEach(b=>b?.dispose?.());document.removeEventListener?.('keydown',keyboard);panel.remove?.();}};
}
