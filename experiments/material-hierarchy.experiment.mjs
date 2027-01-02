import {FINE_COVERAGE_FIELDS} from '../src/volume-fine-coverage-controls.mjs';
import {WORKER_WORKBENCH_HOST_AVAILABILITY} from '../src/scene-worker-workbench-host.mjs';
import {Group,LineSegments,EdgesGeometry,BoxGeometry,LineBasicMaterial,BufferGeometry,Float32BufferAttribute} from '../lib/three.core.js';
export default {
 id:'material-hierarchy',title:'Adaptive fire material',
 async create({host,inputs={},record,updateInputs}){
  const workerAvail=host?.[WORKER_WORKBENCH_HOST_AVAILABILITY];
  const pageSceneAvailable=!workerAvail||workerAvail['scene.open']?.available===true;
  const session=pageSceneAvailable?await host.scene.open():null;
  const win=pageSceneAvailable?host.controls.document.defaultView:null;
  // Basin admission applies canonical controls asynchronously, even when no
  // saved scene is opening. Adopt legacy link policy only after that write.
  if(pageSceneAvailable)await host.volume?.ready;
  const settings=host.fire.adaptiveMaterial;
  await settings.adopt(inputs);
  let coverageStatus,mountedDoc=null;
  let overlay=pageSceneAvailable?Boolean(inputs.overlay??false):false,lastRevision=-1,status,panel,controlError=null,observationError=null,acquireInFlight=false,disposed=false;
  let root=null,asset=null,unitEdges=null,materials=[];
  if(session){
   root=new Group();root.name='Material refinement';root.userData.kaminosEditorHelper=true;
   asset=await session.attach(root,{owned:true,presentation:true,metadata:{label:root.name,source:'simulation:adaptive-material-allocation'}});
   const box=new BoxGeometry(1,1,1),geometry=new EdgesGeometry(box);unitEdges=geometry.attributes.position.array.slice();box.dispose();geometry.dispose();
   const colors=[0x7799bb,0x36cc9a,0xe5b45b,0xed7b51,0xda57ac];materials=colors.map(color=>new LineBasicMaterial({color,transparent:true,opacity:.4}));
  }
  const source=()=>win?.__kaminosVolumePrototype??null;
  const requestObservation=opts=>{
   if(typeof settings.observe==='function')return settings.observe(opts);
   return source()?.observeAdaptiveMaterial?.(opts);
  };
  const acquireObservation=()=>{
   if(disposed||session||acquireInFlight)return;
   acquireInFlight=true;
   Promise.resolve()
    .then(()=>requestObservation({header:true,topology:false}))
    .then(()=>{if(!disposed){observationError=null;sync();}})
    .catch(err=>{if(!disposed){observationError=err?.message||String(err);sync();}})
    .finally(()=>{acquireInFlight=false;});
  };
  const runtimeState=()=>source()?.adaptiveMaterialState?.()??host.fire.read?.()?.adaptiveMaterialState??null;
  const read=()=>{
   const {enabled,options}=settings.read(),rt=runtimeState(),emitter=host.fire.read?.();
   const obsStatus=observationError?'observation-failed':(rt?.effective?.observation?.status??(session?'direct':'pending'));
   return {
    enabled,requested:options,overlay,objectId:asset?.id??null,
    error:controlError??observationError??rt?.error??null,
    observationError,observationStatus:obsStatus,
    effective:rt?.effective??null,
    status:(source()?.adaptiveMaterialState||emitter?.active)?'available':'awaiting-fire-runtime',
   };
  };
  const persist=()=>{if(!disposed)updateInputs({overlay});};
  const clear=()=>{if(!root)return;for(const child of [...root.children]){root.remove(child);child.geometry.dispose();}};
  const sync=()=>{
   if(disposed)return;
   if(!session&&observationError!==null&&!acquireInFlight)acquireObservation();
   const state=read(),effective=state.effective,{enabled,requested}=state;
   if(session)source()?.observeAdaptiveMaterial?.({header:true,topology:overlay});
   if(status)status.textContent=controlError?`Allocation unchanged: ${controlError}`:observationError?`Observation unavailable: ${observationError}`:state.error?`Allocation unchanged: ${state.error}`:Number.isFinite(effective?.allocatedBricks)?`${effective.leafBricks.toLocaleString()} leaf bricks · ${effective.allocatedBricks.toLocaleString()} / ${effective.capacity.toLocaleString()} resident bricks · ${(effective.materialBytes/1048576).toFixed(1)} MiB material · ${effective.estimatedCellWork.toLocaleString()} estimated cell updates/restrictions. ${effective.error??''}`:effective?'GPU allocation active · awaiting observed counts.':enabled?'Enable the world field in the fire Quality controls to allocate material.':'Adaptive material off; ordinary world transport active.';
   const activeEl=mountedDoc?.activeElement??(pageSceneAvailable?host.controls.document.activeElement:null);
   if(panel){for(const el of panel.querySelectorAll('[data-setting]')){if(activeEl===el)continue;const k=el.dataset.setting;el.value=String(k.startsWith('weight.')?requested.weights[k.slice(7)]:requested[k]);}for(const el of panel.querySelectorAll('[data-toggle]'))el.checked=el.dataset.toggle==='setEnabled'?enabled:overlay;}
   if(coverageStatus){const c=host.fire.coverage.read();for(const el of panel.querySelectorAll('[data-coverage]'))if(activeEl!==el&&!el.classList.contains('scrubbing'))el.value=String(c.options[el.dataset.coverage]);
    const age=Number.isFinite(c.demandSampledAt)?Math.max(0,performance.now()/1000-c.demandSampledAt):null;
    coverageStatus.textContent=`${c.status}${c.error?': '+c.error:''} · ${c.moves} moves / ${c.checks} checks${c.sourceCoverage!==undefined?' · source coverage '+Math.round(c.sourceCoverage*100)+'%':''}${c.options.mode==='fire'?' · fire demand: '+(c.demandStatus??'awaiting measurement')+(age!==null?' ('+age.toFixed(1)+' s old)':''):''}${c.headroomPending?' · Headroom waiting for coverage or World bounds':''}${c.worldLimited?' · World bounds limit following':''}`;
   }
   if(root){
    root.visible=overlay&&!!effective;
    if(overlay&&effective&&Array.isArray(effective.bricks)&&lastRevision!==effective.revision){
     clear();const levels=new Map();for(const b of effective.bricks)if(b.level>0){if(!levels.has(b.level))levels.set(b.level,[]);levels.get(b.level).push(b);}
     for(const [level,bricks] of levels){
      const positions=new Float32Array(bricks.length*unitEdges.length);
      for(let i=0;i<bricks.length;i++)for(let j=0;j<unitEdges.length;j++)positions[i*unitEdges.length+j]=bricks[i].min[j%3]+(unitEdges[j]+.5)*bricks[i].width;
      const batch=new BufferGeometry();batch.setAttribute('position',new Float32BufferAttribute(positions,3));root.add(new LineSegments(batch,materials[level%materials.length]));
     }lastRevision=effective.revision;
    }
    if(effective?.anchor){root.position.fromArray(effective.anchor.translate);root.scale.setScalar(effective.anchor.scale);}
   }
  };
  let rafId=null,rafWin=null;
  const pendingWrites=new Set();
  const stop=session?session.onFrame(sync):(host.scene?.materials?.subscribe?.(sync)??(()=>{}));
  const after=(res,fn)=>{
   if(res&&typeof res.then==='function'){
    const tracked=res.then(fn);
    pendingWrites.add(tracked);
    tracked.finally(()=>pendingWrites.delete(tracked)).catch(()=>{});
    return tracked;
   }
   return fn(res);
  };
  const operations={
   setCoverage(patch){if(!host.fire.coverage)throw Error('Fine coverage controls unavailable');return after(host.fire.coverage.set(patch),()=>{controlError=null;sync();return host.fire.coverage.read();});},
   setOptions(patch){return after(settings.set({options:patch}),()=>{controlError=null;persist();sync();record({kind:'material-allocation.policy',requested:patch,effective:read()});return read();});},
   setEnabled(value){return after(settings.set({enabled:value}),()=>{if(!disposed&&!session)acquireObservation();lastRevision=-1;controlError=null;persist();sync();record({kind:'material-allocation.enabled',effective:read()});return read();});},
   setOverlay(value){if(!session)throw Error('3D brick refinement overlay requires the page scene host');overlay=!!value;lastRevision=-1;persist();sync();session.redraw();return read();},
  };
  const drags=[];
  return {read,operations,
   mount({root:target,document,invoke}){
    panel=target;mountedDoc=document;
    const heading=document.createElement('p');heading.textContent='Refinement follows reaction, mixing and material structure throughout the world field. Settings are saved with scenes and basins. Closing this panel keeps the simulation running.';target.append(heading);
    for(const [label,key] of [['Adaptive material','setEnabled'],['Show refinement','setOverlay']]){const row=document.createElement('label'),el=document.createElement('input');el.type='checkbox';el.dataset.toggle=key;if(key==='setEnabled')el.dataset.reconstructionSource='true';if(key==='setOverlay'&&!session){el.disabled=true;row.title='3D brick refinement overlay requires the page scene host';}el.checked=key==='setEnabled'?read().enabled:overlay;el.addEventListener('change',()=>Promise.resolve(invoke(key,el.checked)).catch(fail));row.style.cssText='display:block;margin:12px 0';row.append(el,document.createTextNode(' '+label));target.append(row);}
    const descriptions={budget:'Extra material work relative to the coarse world field. Includes resident parent bricks and restriction work; an estimate, not milliseconds.',spread:'Higher values favor covering more fire before spending another level on an already refined region.',maxDetail:'Maximum resolution doublings above the world material grid. Rendering currently uses the world material texture resolution.',lookahead:'Motion guard in multiples of the current material transport step. An interpolation footprint is always retained.',persistence:'Additional priority for keeping an existing split. Zero reallocates solely from current demand.'};
    function fail(e){controlError=e.message;sync();}
    const control=(label,key,step,parent=target)=>{const row=document.createElement('label'),grip=document.createElement('span'),el=document.createElement('input');grip.textContent=label;el.type='number';el.min='0';el.step=key==='maxDetail'?'1':'any';el.className='transform-input';el.dataset.setting=key;el.dataset.reconstructionSource='true';el.setAttribute('aria-label',label);row.title=descriptions[key]??'Importance weight in the allocation objective; zero ignores this signal.';
     el.addEventListener('input',()=>{if(!el.value.trim()||!Number.isFinite(Number(el.value)))return;const value=Number(el.value);Promise.resolve(invoke('setOptions',key.startsWith('weight.')?{weights:{[key.slice(7)]:value}}:{[key]:value})).catch(fail);});row.style.cssText='display:grid;grid-template-columns:1fr 8rem;align-items:center;gap:12px;margin:10px 0';el.style.width='100%';row.append(grip,el);parent.append(row);drags.push(host.controls.installNumberDrag({input:el,grip,step}));el.title=row.title;};
    control('Extra material budget','budget',.1);control('Spread','spread',.1);control('Maximum detail','maxDetail',1);control('Persistence','persistence',.05);control('Motion lookahead','lookahead',.1);
    const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent='Refinement priorities';details.append(summary);target.append(details);
    for(const k of ['reaction','mixing','thermal','smoke'])control(k[0].toUpperCase()+k.slice(1),'weight.'+k,.1,details);
    if(host.fire.coverage){
     const group=document.createElement('details'),title=document.createElement('summary');title.textContent='Fine coverage · follow moving fire';group.open=true;group.append(title);target.append(group);
     const explanation=document.createElement('p');explanation.textContent='Move fixed-size Fine coverage while gas stays in world space. Manual box edits hold following until a source or setting changes. Fire + sources uses adaptive material measurements.';group.append(explanation);
     for(const f of FINE_COVERAGE_FIELDS){const row=document.createElement('label'),label=document.createElement('span'),el=document.createElement(f.key==='mode'?'select':'input');label.textContent=f.label;row.title=f.description;el.title=f.description;el.dataset.coverage=f.key;el.dataset.reconstructionSource='true';el.setAttribute('aria-label',f.label);el.className='transform-input';
      if(f.key==='mode'){el.style.padding='2px 7px';for(const [value,text] of [['off','Off'],['sources','Sources'],['fire','Fire + sources']]){const option=document.createElement('option');option.value=value;option.textContent=text;el.append(option);}}
      else{el.type='number';el.min='0';el.step='any';drags.push(host.controls.installNumberDrag({input:el,grip:label,step:(f.key==='interval'||f.key==='hysteresis') ? .05 : .1}));}
      el.addEventListener('change',()=>{if(!el.value.trim())return;Promise.resolve(invoke('setCoverage',{[f.key]:f.key==='mode'?el.value:Number(el.value)})).catch(fail);});
      row.style.cssText='display:grid;grid-template-columns:1fr 8rem;align-items:center;gap:12px;margin:10px 0';row.append(label,el);group.append(row);
     }
     coverageStatus=document.createElement('p');coverageStatus.style.cssText='font-size:12px;line-height:1.6;color:#b2c6d2';coverageStatus.setAttribute('role','status');group.append(coverageStatus);
    }
    status=document.createElement('p');status.style.cssText='font-size:12px;line-height:1.6;color:#b2c6d2';status.setAttribute('role','status');target.append(status);
    if(!session)acquireObservation();
    sync();
    if(!session&&typeof document?.defaultView?.requestAnimationFrame==='function'){
     rafWin=document.defaultView;
     const tick=()=>{if(disposed)return;sync();rafId=rafWin.requestAnimationFrame(tick);};
     rafId=rafWin.requestAnimationFrame(tick);
    }
   },
   async dispose(){
    disposed=true;
    if(rafId!==null)rafWin?.cancelAnimationFrame?.(rafId);rafId=null;
    stop();for(const d of drags)d?.dispose?.();clear();for(const m of materials)m.dispose();
    if(pendingWrites.size)await Promise.allSettled([...pendingWrites]);
    let releaseError=null;
    try{await requestObservation({header:false,topology:false});}catch(err){releaseError=err;}
    if(session)await session.dispose();
    if(releaseError)throw releaseError;
   },
  };
 },
};
