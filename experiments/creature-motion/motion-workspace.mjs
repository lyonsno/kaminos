import {installRelativeNumberDrag} from '../../src/scene-control-history.mjs';
import {sessionMotions,skeletonMotionKey,motionText,groupMotionTakes} from './motion-collection.mjs';
import {generateSkeletonMotion,stopSkeletonMotion} from './motion-generation.mjs';

export function mountMotionWorkspace({document,reference,spec,options,onPreview,onApply,onRestore,onFrame}){
 const scrubs=[];let stageScrubs=[];
 const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 const root=el('section');root.className='motion-workspace';root.hidden=true;root.setAttribute('aria-label','Motion workspace');
 const style=el('style',`.motion-workspace{background:#20272b;color:#e2e9ec;padding:12px 16px;border-top:1px solid #58666d;font:12px system-ui;display:grid;gap:9px;overflow:hidden}.motion-workspace[hidden]{display:none}.motion-workspace header,.motion-workspace form,.motion-workspace .motion-tools{display:flex;gap:9px;align-items:center}.motion-workspace header strong{flex:1}.motion-workspace button,.motion-workspace input,.motion-workspace select{background:#303a40;color:inherit;border:1px solid #647780;border-radius:5px;padding:7px}.motion-workspace input[name=prompt]{flex:1;min-width:100px}.motion-workspace form .authoring-number-wrap{flex:0 0 75px;width:75px}.motion-workspace input[name=seed]{width:100%}.motion-workspace .motion-cards{display:flex;gap:10px;overflow-x:auto;min-height:145px}.motion-workspace .motion-shelf{display:flex;gap:12px;min-width:0}.motion-workspace .motion-cards{min-width:0;flex:1}.motion-workspace .motion-live{flex:0 0 220px}.motion-workspace .motion-live[hidden]{display:none}.motion-workspace article.motion-active{border:2px solid #89d7e4;background:#233b43}.motion-workspace .motion-tools{flex-wrap:wrap}.motion-workspace article select{width:100%;min-width:0;font-size:11px}.motion-workspace article details{font-size:11px}.motion-workspace article{align-content:start;flex:0 0 210px;background:#161e23;border:1px solid #44535c;border-radius:6px;padding:7px;display:grid;gap:5px}.motion-workspace article[data-preview=true]{border-color:#89d7e4}.motion-workspace canvas{width:190px;height:80px}.motion-workspace .motion-caption{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}.motion-workspace .motion-status{color:#b4c6ce}.motion-workspace .motion-actions{display:flex;gap:5px}.motion-workspace .motion-actions button{padding:4px 8px}.motion-workspace [role=alert]{color:#ffb8aa}`);
 const header=el('header'),title=el('strong','Motions · '+(reference.skeleton.name??'This skeleton')),close=el('button','Close');close.type='button';header.append(title,close);
 const form=el('form'),prompt=el('input'),seed=el('input'),make=el('button','Make motion'),stop=el('button','Stop');prompt.name='prompt';prompt.placeholder='What should it do?';prompt.setAttribute('aria-label','Motion description');prompt.value=spec?.prompt??`A ${reference.skeleton.name??'creature'} walks forward.`;seed.name='seed';seed.type='number';seed.min='0';seed.step='1';seed.value='1';seed.setAttribute('aria-label','Motion seed');make.type='submit';stop.type='button';stop.disabled=true;form.append(prompt,seed,make,stop);
 const settings=el('div');settings.className='motion-tools';
 const quality=el('input'),qualityLabel=el('label','Quality '),qualityValue=el('span','Standard'),hold=el('input'),holdLabel=el('label','Hold seed '),guidance=el('input'),guidanceLabel=el('label','Guidance ');
 quality.type='number';quality.min='-1';quality.max='0';quality.style.width='65px';quality.step='.25';quality.value='0';quality.setAttribute('aria-label','Motion quality');quality.title='Faster to Standard. Advanced tolerances allow further exploration.';qualityLabel.append(quality,qualityValue);
 hold.type='checkbox';holdLabel.append(hold);guidance.type='number';guidance.step='.5';guidance.value='3';guidance.style.width='55px';guidance.setAttribute('aria-label','Motion guidance');guidanceLabel.append(guidance);
 quality.oninput=()=>{qualityValue.textContent=Number(quality.value)===0?'Standard':Number(quality.value)<0?'Faster':'More accurate';};
 const advanced=el('details'),advancedTitle=el('summary','Advanced'),rtolInput=el('input'),atolInput=el('input');advanced.append(advancedTitle);for(const [field,label]of [[rtolInput,'Relative tolerance'],[atolInput,'Absolute tolerance']]){field.type='number';field.step='any';field.placeholder='From quality';field.style.width='110px';field.setAttribute('aria-label',label);const l=el('label',label+' ');l.append(field);advanced.append(l);}settings.append(qualityLabel,holdLabel,guidanceLabel,advanced);
 const tools=el('div'),view=el('select'),save=el('button','Export motions'),openLabel=el('label','Import motions '),file=el('input'),restore=el('button','Restore assigned motion'),memory=el('span');tools.className='motion-tools';view.setAttribute('aria-label','Motion thumbnail style');for(const [value,text]of [['loop','Loop'],['onion','Onion skin'],['both','Both']]){const o=el('option',text);o.value=value;view.append(o);}file.style.width='150px';file.type='file';file.accept='.json';file.setAttribute('aria-label','Import motions');openLabel.append(file);
 const space=el('select');space.setAttribute('aria-label','Motion preview coordinates');for(const [value,label]of [['ground','Ground & travel'],['root','Follow root']]){const o=el('option',label);o.value=value;space.append(o);}tools.append(view,space,restore,save,openLabel,memory);
 const status=el('div' ,'All results stay in this page session. Export motions to keep them across reloads.'),error=el('div'),cards=el('div'),live=el('div'),shelf=el('div');status.className='motion-status';status.setAttribute('role','status');error.setAttribute('role','alert');cards.className='motion-cards';live.className='motion-live';live.setAttribute('aria-label','Current generation');shelf.className='motion-shelf';shelf.append(live,cards);root.append(style,header,form,settings,tools,status,error,shelf);
 const key=skeletonMotionKey(reference);let disposed=false,pending=false,preview=null,thumbs=[],stopRequested=false;const selectedStages=new Map(),selectedTakes=new Map(),expanded=new Set();
 const browsingStatus=message=>{if(!(pending&&stopRequested))status.textContent=message;};
 const run=async fn=>{error.textContent='';try{return await fn();}catch(e){error.textContent=e.message;}};
 const download=(value,name)=>{const url=URL.createObjectURL(new Blob([motionText(value)],{type:'application/json'}));const a=el('a');a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);};
 function render(){
  if(disposed)return;stageScrubs.splice(0).forEach(s=>s.dispose());const rows=sessionMotions.list(key),histories=sessionMotions.generations(key);cards.replaceChildren();live.replaceChildren();thumbs=[];
  const bytes=rows.reduce((n,r)=>n+r.bytes,0)+histories.reduce((n,r)=>n+(r.bytes??0),0);memory.textContent=`${rows.length} motions · ${(bytes/1048576).toFixed(1)} MB`;
  const active=histories.filter(h=>h.status==='running');live.hidden=!active.length;
  for(const h of active){const article=el('article');article.className='motion-active';article.append(el('strong','Generating now'),el('div',h.prompt),el('small',`seed ${h.seed} · guidance ${h.solver.cfgScale}`));if(h.samples.length)addPreview(article,{id:h.id,history:h,motion:h.samples.at(-1)},true);else article.append(el('small','Preparing text and model…'));live.append(article);}
  for(const group of groupMotionTakes(rows,histories)){
   const article=el('article'),caption=el('strong',group.prompt??'Retained motion');caption.className='motion-caption';caption.title=caption.textContent;article.append(caption);
   const select=el('select');select.setAttribute('aria-label','Take for '+group.prompt);
   for(const [i,r]of group.takes.entries()){const m=r.motion,h=r.history,solver=m?.consumerReport?.solver??h?.solver;const o=el('option',`Take ${i+1} · seed ${m?.seed??h?.seed??'—'}${solver?` · guidance ${solver.cfgScale}`:''}${h&&h.status!=='completed'?` · ${h.status}`:''}`);o.value=r.id;select.append(o);}
   const selected=group.takes.find(r=>r.id===selectedTakes.get(group.id))??group.takes.at(-1);select.value=selected.id;select.onchange=()=>{selectedTakes.set(group.id,select.value);render();};article.append(select);article.dataset.preview=String(preview===selected.id);
   addPreview(article,selected,false);cards.append(article);
  }
 }
 function addPreview(article,row,active){
  const h=row.history,canvas=el('canvas'),actions=el('div'),info=el('small');canvas.width=380;canvas.height=200;canvas.setAttribute('aria-label',row.motion?.prompt??h?.prompt??'Motion preview');actions.className='motion-actions';
  const completed=row.motion?.status==='completed';let m=row.motion;
  if(h?.samples.length&&(active||expanded.has(h.id)))m=h.samples[Math.min(selectedStages.get(h.id)??h.samples.length-1,h.samples.length-1)];
  if(m){article.append(canvas);thumbs.push(thumbnail(canvas,m));}else article.append(el('small','No partial was produced.'));
  const describe=()=>{info.textContent=m?.refinement?`${h.status} · refinement ${(m.refinement.t*100).toFixed(0)}% · ${m.refinement.evaluations} evaluations`:m?`${(m.frames/m.skeleton.fps).toFixed(1)} s · completed`:h.status;};describe();article.append(info);
  if(completed){const tryIt=el('button','Preview'),use=el('button','Use on creature');tryIt.onclick=()=>run(async()=>{const result=await onPreview(row);if(result?.status==='superseded')return;preview=row.id;browsingStatus('Previewing this take. Your assigned motion is preserved.');render();});use.onclick=()=>run(async()=>{const result=await onApply(row);if(result?.status==='superseded')return;preview=row.id;browsingStatus('Assigned to this creature. Other takes remain available.');render();});actions.append(tryIt,use);}
  if(h?.samples.length){const details=el('details'),summary=el('summary',active?'Live refinement':`Refinement history · ${h.samples.length} stages`),stage=el('input'),follow=el('button','Follow latest');details.open=active||expanded.has(h.id);details.append(summary);stage.type='number';stage.style.width='65px';stage.min='0';stage.max=String(h.samples.length-1);stage.value=String(selectedStages.get(h.id)??h.samples.length-1);stage.setAttribute('aria-label','Generation refinement stage');
   const update=()=>{
    const index=selectedStages.get(h.id)??h.samples.length-1;
    m=h.samples[index];Object.assign(thumbs.find(x=>x.canvas===canvas),thumbnail(canvas,m));describe();
   };
   const validStage=()=>stage.value!==''&&Number.isInteger(Number(stage.value))&&Number(stage.value)>=0&&Number(stage.value)<h.samples.length;
   stage.oninput=()=>{
    if(!validStage())return;
    selectedStages.set(h.id,Number(stage.value));expanded.add(h.id);update();
   };
   stage.addEventListener('change',()=>{if(!validStage())stage.value=String(selectedStages.get(h.id)??h.samples.length-1);});
   follow.onclick=()=>{selectedStages.delete(h.id);stage.value=stage.max;update();};
   details.ontoggle=()=>{if(!canvas.isConnected)return;if(details.open){expanded.add(h.id);update();}else{expanded.delete(h.id);if(row.motion){m=row.motion;Object.assign(thumbs.find(x=>x.canvas===canvas),thumbnail(canvas,m));describe();}}};details.append(stage,follow);article.append(details);stageScrubs.push(installRelativeNumberDrag({input:stage,step:1}));
  }
  const solver=row.motion?.consumerReport?.solver??h?.solver;if(solver)article.title=`rtol ${solver.rtol} · atol ${solver.atol} · guidance ${solver.cfgScale}`;article.append(actions);
 }
 function thumbnail(canvas,m){
   // One scale over the entire clip; recenter root travel only for thumbnails.
   const positions=m.positions,J=m.joints,ground=space.value==='ground';let lo=[Infinity,ground?0:Infinity],hi=[-Infinity,ground?0:-Infinity];
   const point=(f,j)=>{const i=(f*J+j)*3,r=ground?0:f*J*3;return [positions[i+2]-positions[r+2]+.35*(positions[i]-positions[r]),positions[i+1]-(ground?0:positions[r+1])];};
   for(let f=0;f<m.frames;f++)for(let j=0;j<J;j++){const p=point(f,j);for(let k=0;k<2;k++){lo[k]=Math.min(lo[k],p[k]);hi[k]=Math.max(hi[k],p[k]);}}
   return {canvas,m,point,lo,hi};
 }
 function draw(time){if(disposed||root.hidden)return;for(const {canvas,m,point,lo,hi}of thumbs){const rect=canvas.getBoundingClientRect(),shelf=root.getBoundingClientRect();if(rect.right<shelf.left||rect.left>shelf.right)continue;const ctx=canvas.getContext('2d');ctx.clearRect(0,0,380,200);const scale=Math.min(340/Math.max(.01,hi[0]-lo[0]),170/Math.max(.01,hi[1]-lo[1]));const xy=(f,j)=>{const p=point(f,j);return [190+(p[0]-(lo[0]+hi[0])/2)*scale,100-(p[1]-(lo[1]+hi[1])/2)*scale];};if(space.value==='ground'){const y=100+(lo[1]+hi[1])/2*scale;ctx.strokeStyle='#71848b';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(380,y);ctx.stroke();}const pose=(f,alpha)=>{ctx.strokeStyle=`rgba(136,215,227,${alpha})`;ctx.lineWidth=3;ctx.beginPath();m.skeleton.parents.forEach((p,j)=>{if(p<0)return;const a=xy(f,p),b=xy(f,j);ctx.moveTo(...a);ctx.lineTo(...b);});ctx.stroke();};if(view.value!=='loop')for(const f of [0,Math.floor((m.frames-1)/3),Math.floor(2*(m.frames-1)/3),m.frames-1])pose(f,.22);if(view.value!=='onion')pose(Math.floor(time/1000*m.skeleton.fps)%m.frames,1);}}
 space.onchange=render;
 const unsubscribe=sessionMotions.subscribe(render);let stopFrames=null;
 close.onclick=()=>{root.hidden=true;stopFrames?.();stopFrames=null;};restore.onclick=()=>run(async()=>{const result=await onRestore();if(result?.status==='superseded')return;preview=null;browsingStatus('Showing the assigned motion. All alternatives remain in the collection.');render();});save.onclick=()=>download(sessionMotions.export(),'skeleton-motions.json');file.onchange=()=>run(async()=>{if(file.files?.[0])await sessionMotions.import(JSON.parse(await file.files[0].text()));file.value='';});
 async function generate(input){
  if(pending)throw Error('Motion generation is already running');if(!spec)throw Error('This skeleton has no generation bundle attached');
  input={...input,prompt:input.prompt?.trim()};
  const q=Number(input.quality??quality.value),rtol=input.rtol??(rtolInput.value?Number(rtolInput.value):1e-3*10**(-q)),atol=input.atol??(atolInput.value?Number(atolInput.value):1e-6*10**(-q)),cfgScale=Number(input.cfgScale??guidance.value);
  if(!Number.isFinite(q)||q< -1||q>0)throw Error('Quality must stay between Faster and Standard; use Advanced tolerances to explore further');
  if(![rtol,atol].every(v=>Number.isFinite(v)&&v>0)||!Number.isFinite(cfgScale))throw Error('Quality and guidance must be finite');
  const id=crypto.randomUUID();sessionMotions.beginGeneration({id,status:'running',skeletonKey:key,prompt:input.prompt,seed:input.seed,solver:{rtol,atol,cfgScale},samples:[]});
  pending=true;stopRequested=false;make.disabled=true;stop.disabled=false;error.textContent='';
  try{const motion=await generateSkeletonMotion({spec,reference,prompt:input.prompt,seed:input.seed,rtol,atol,cfgScale,options,onPartial:m=>sessionMotions.appendPartial(id,m),onProgress:s=>{if(stopRequested)return;status.textContent=[s.phase,s.stage,s.detail,s.progress?.evaluations!==undefined?`${s.progress.evaluations} evaluations`:null,s.progress?.acceptedT!==undefined?`${(s.progress.acceptedT*100).toFixed(1)}% solved · ${s.progress.acceptedSteps} accepted · ${s.progress.rejectedSteps} retried`:null].filter(Boolean).join(' · ');}});
   const row=await sessionMotions.add(motion);sessionMotions.finishGeneration(id,'completed');status.textContent='Motion added. Its refinement history and every earlier result remain here.';return {id:row.id,skeletonKey:row.skeletonKey,generationId:id};
  }catch(e){sessionMotions.finishGeneration(id,stopRequested?'stopped':'failed',e.message);if(stopRequested){status.textContent='Stopped. Captured partials remain in the shelf and export.';return {status:'stopped',generationId:id};}error.textContent=e.message;throw e;
  }finally{pending=false;make.disabled=false;stop.disabled=true;}
 }
 function stopGeneration(){stopRequested=true;stop.disabled=true;status.textContent='Stopping · waiting for the current GPU work to settle…';stopSkeletonMotion();}
 form.onsubmit=event=>{event.preventDefault();return run(async()=>{await generate({prompt:prompt.value,seed:Number(seed.value)});if(!hold.checked)seed.value=String(Number(seed.value)+1);});};stop.onclick=stopGeneration;
 if(!spec){make.disabled=true;status.textContent='Browsing retained motions. This skeleton has no generation bundle attached.';}
 for(const [input,step]of [[quality,.01],[seed,1],[guidance,.05],[rtolInput,.00001],[atolInput,.00000001]])scrubs.push(installRelativeNumberDrag({input,step}));
 render();return {node:root,generate,stop:stopGeneration,open(){root.hidden=false;render();stopFrames??=onFrame(({timestampMs})=>draw(timestampMs));},read:()=>({open:!root.hidden,pending,preview,count:sessionMotions.list(key).length}),dispose(){if(pending)stopGeneration();disposed=true;scrubs.splice(0).forEach(s=>s.dispose());stageScrubs.splice(0).forEach(s=>s.dispose());unsubscribe();stopFrames?.();root.remove();}};
}
