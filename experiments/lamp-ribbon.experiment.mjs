import {Group,Mesh,RingGeometry,PlaneGeometry,MeshBasicMaterial,Vector3,DoubleSide} from '../lib/three.core.js';

const DEFAULTS=Object.freeze({
 blueEnabled:true,
 orangeEnabled:true,
 ribbonEnabled:true,
 ribbonCurl:0.90,
 ribbonThickness:1.25,
 smokeAlbedo:0.92,
 smokeExtinction:3.4,
 scatteredGain:1.0,
 smokeHandoff:1,
 lampEnabled:true,
 lampTransport:1,
 lampSubdivision:2,
 lampGridWidth:32,
 lampBlocksPerLevel:1,
 lampOrders:1,
 lampDomainScale:0.52,
});

function clamp(v,lo,hi){return Math.min(hi,Math.max(lo,v));}

function directionYawPitch([dx,dy,dz]){
 const len=Math.hypot(dx,dy,dz)||1;
 const x=dx/len,y=dy/len,z=dz/len;
 const yaw=Math.hypot(x,z)<1e-8?0:(Math.atan2(z,x)*180/Math.PI+360)%360;
 const pitch=Math.asin(clamp(y,-1,1))*180/Math.PI;
 return {yaw,pitch,dir:[x,y,z]};
}

function makeNozzleHandle(name,colorHex,isRibbon=false){
 const group=new Group();
 group.name=name;
 const mat=new MeshBasicMaterial({color:colorHex,wireframe:true,side:DoubleSide,depthTest:false,depthWrite:false});
 const geo=isRibbon?new PlaneGeometry(0.08,0.52,1,4):new RingGeometry(0.055,0.095,20);
 const mesh=new Mesh(geo,mat);
 mesh.rotation.x=-Math.PI/2;
 mesh.renderOrder=1001;
 mesh.userData.kaminosEditorHelper=true;
 group.userData.kaminosEditorHelper=true;
 group.add(mesh);
 return {group,mesh,dispose(){geo.dispose();mat.dispose();}};
}

export default {
 id:'lamp-ribbon',
 title:'The LAMP · Two-Colored Curling Smoke Ribbon',
 async create({host,inputs={},record,updateInputs=()=>{}}){
  let state={...DEFAULTS,...inputs};
  const session=await host.scene.open();
  await host.volume.ready;
  let createdFireAdded=false;
  if(!host.volume.get()?.isActive?.()){
   await host.fire.add();
   await host.volume.ready;
   createdFireAdded=true;
  }
  const runtime=host.volume.get();
  if(!runtime?.setOpticalParticles||!runtime?.setOpticalParticleNozzles)throw Error('Active volume runtime does not support LAMP optical particle nozzles');

  runtime.prepareParticleSimulationReaction?.();
  const priorParticles=structuredClone(runtime.opticalParticleSettings());
  const priorReaction=runtime.opticalParticleState?.()?.simulationReaction?structuredClone(runtime.opticalParticleState().simulationReaction):null;
  const priorDebug=runtime.debugState();
  const priorImmersed=priorDebug?.immersedSources?.active?structuredClone(priorDebug.immersedSources.requested??[]):null;
  const priorPaused=priorDebug?.simulationPaused===true;
  const priorEnv=globalThis.kaminosAuthoringParameters?.read?.('@parameter:env-intensity-slider')?.value;
  try{globalThis.kaminosAuthoringParameters?.set?.('@parameter:env-intensity-slider',{value:0.06});}catch{}

  function domainFrame(){
   const ut=runtime.debugState?.()?.unitTransform;
   return {translate:ut?.translate??[0,0,0],scale:ut?.scale??1};
  }
  function domainToWorld(pos){
   const {translate,scale}=domainFrame();
   return pos.map((v,i)=>v*scale+translate[i]);
  }
  function worldToDomain(pos){
   const {translate,scale}=domainFrame();
   return pos.map((v,i)=>clamp((v-translate[i])/scale,-0.94,i===1?2.85:0.94));
  }

  const doc=host.controls.document,win=doc.defaultView;
  const savedDom=[];
  const DOM_CONTROL_IDS=[
   'volume-steps','volume-render-scale','volume-emitter-source-law','volume-flow-rate','volume-density','volume-exposure',
   'volume-physical-smoke-extinction','volume-physical-smoke-albedo','volume-physical-ambient',
   'volume-physical-kelvin-per-heat','volume-physical-soot-burnout-rate','volume-physical-thermal','volume-physical-clean',
   'volume-physical-white','volume-physical-exposure',
  ];
  for(const id of DOM_CONTROL_IDS){
   const el=doc.getElementById(id);
   if(el)savedDom.push([el,el.type==='checkbox'?el.checked:el.value]);
  }
  const lookSelect=doc.getElementById('viewport-studio-look-select');
  const priorLook=lookSelect?.value??null;
  if(lookSelect&&lookSelect.value!=='obsidian-stage'){
   lookSelect.value='obsidian-stage';
   lookSelect.dispatchEvent(new win.Event('change',{bubbles:true}));
  }

  function setDomControls(pairs){
   const changed=[];
   for(const [id,val] of pairs){
    const el=doc.getElementById(id);
    if(!el)continue;
    if(el.type==='range'){
     if(el.min!==''&&Number(val)<Number(el.min))el.min=String(val);
     if(el.max!==''&&Number(val)>Number(el.max))el.max=String(val);
    }
    const str=String(val);
    if(el.value!==str){el.value=str;changed.push(el);}
   }
   for(const el of changed)el.dispatchEvent(new win.Event('input',{bubbles:true}));
  }

  const blueHandle=makeNozzleHandle('Blue clean flame',0x3b8cff,false);
  const ribbonHandle=makeNozzleHandle('Cold smoke ribbon',0xc8d4e3,true);
  const orangeHandle=makeNozzleHandle('Sooty orange flame',0xff8a24,false);

  blueHandle.group.position.fromArray(domainToWorld(inputs.bluePos??[-0.56,-0.78,0]));
  ribbonHandle.group.position.fromArray(domainToWorld(inputs.ribbonPos??[0.0,-0.80,0]));
  orangeHandle.group.position.fromArray(domainToWorld(inputs.orangePos??[0.58,-0.78,0]));

  const [blueAsset,ribbonAsset,orangeAsset]=await Promise.all([
   session.attach(blueHandle.group,{owned:true,metadata:{label:'Blue clean flame',type:'experiment'}}),
   session.attach(ribbonHandle.group,{owned:true,metadata:{label:'Cold smoke ribbon',type:'experiment'}}),
   session.attach(orangeHandle.group,{owned:true,metadata:{label:'Sooty orange flame',type:'experiment'}}),
  ]);

  let lastPoseKey='';
  let syncPanel=()=>{};

  function objectDomainPose(handle){
   handle.group.updateMatrixWorld(true);
   const pos=worldToDomain(handle.group.position.toArray());
   const up=new Vector3(0,1,0).applyQuaternion(handle.group.quaternion).normalize().toArray();
   const right=new Vector3(1,0,0).applyQuaternion(handle.group.quaternion).normalize().toArray();
   return {pos,up,right};
  }

  function applyPhysicalControls(){
   setDomControls([
    ['volume-steps',24],
    ['volume-render-scale',0.75],
    ['volume-emitter-source-law','immersed-source'],
    ['volume-flow-rate',0],
    ['volume-density',1.0],
    ['volume-exposure',1.0],
    ['volume-physical-smoke-extinction',state.smokeExtinction],
    ['volume-physical-smoke-albedo',state.smokeAlbedo],
    ['volume-physical-ambient',0.0],
    ['volume-physical-kelvin-per-heat',1810],
    ['volume-physical-soot-burnout-rate',0],
    ['volume-physical-thermal',2.6],
    ['volume-physical-clean',5.8],
    ['volume-physical-white',5400],
    ['volume-physical-exposure',0.35],
   ]);
   runtime.setControls({
    raySteps:24,
    renderScale:0.75,
    emitterSourceLaw:'immersed-source',
    flowRate:0,
    worldSmoke:'off',
    density:1.0,
    exposure:1.0,
    physicalSmokeExtinction:state.smokeExtinction,
    physicalSmokeAlbedo:state.smokeAlbedo,
    physicalAmbient:0.0,
    physicalKelvinPerHeat:1810,
    physicalSootBurnoutRate:0,
    physicalThermalStrength:2.6,
    physicalCleanStrength:5.8,
    physicalWhiteBalance:5400,
    physicalExposureEV:0.35,
   });
  }

  function applyParticleSettings(){
   if(runtime.setParticleSimulationReaction&&runtime.opticalParticleState?.()?.simulationReaction){
    runtime.setParticleSimulationReaction({burnTime:12.5,cooling:8.5,sootYield:0.24});
   }
   runtime.setOpticalParticles({
    enabled:true,
    showParticles:true,
    showRaymarch:false,
    acquisitionMode:2,
    capacity:65536,
    emitterBirthsPerStep:0,
    birthsEnabled:true,
    updateEnabled:true,
    reactionEnabled:true,
    transportEnabled:true,
    exchangeEnabled:false,
    groupingEnabled:false,
    carryVelocity:true,
    nozzleBlend:0.88,
    velocityDecay:0.07,
    depthMode:1,
    depthSlices:24,
    depthScale:0.5,
    precomputeVisibility:false,
    radius:0.46,
    stretch:1.55,
    thicknessRadius:0.46,
    flowAlignment:0.85,
    emissionEdgeSoftness:0.55,
    extinctionEdgeSoftness:0.65,
    burnTime:7.2,
    cooling:9.5,
    heatRelease:0.34,
    sootYield:0.24,
    smokeLife:84,
    stateLife:1,
    lifeFuel:22,
    lifeHeat:20,
    lifeSmoke:76,
    lifeQuiet:14,
    lifeFade:0.28,
    scatteredGain:state.scatteredGain,
    smokeHandoff:state.smokeHandoff?1:0,
    smokeGridWidth:24,
    smokeHandoffAge:30,
    smokeHandoffSteps:8,
    smokeHandoffHeat:0.18,
    smokeHandoffFuel:0.04,
    smokeHandoffGlow:0.006,
    smokeHandoffSupport:0,
    lampEnabled:state.lampEnabled,
    lampTransport:state.lampTransport,
    lampSubdivision:state.lampSubdivision,
    lampGridWidth:state.lampGridWidth,
    lampBlocksPerLevel:state.lampBlocksPerLevel,
    lampOrders:state.lampOrders,
    lampDomainScale:state.lampDomainScale,
   });
  }

  function applyNozzlesAndFluidSources(){
   const blue=objectDomainPose(blueHandle);
   const ribbon=objectDomainPose(ribbonHandle);
   const orange=objectDomainPose(orangeHandle);

   const blueDir=directionYawPitch(blue.up);
   const orangeDir=directionYawPitch(orange.up);
   // Subtle leftward lean of ribbon launch + elevated cross-draft bends the rising smoke sheet into an overhanging curl above the blue flame!
   const curl=clamp(state.ribbonCurl,0,1.25);
   const ribbonLaunch=directionYawPitch([ribbon.up[0]-0.08*curl,ribbon.up[1],ribbon.up[2]]);
   const curlDraft=directionYawPitch([-0.92,0.36,0]);

   const baseImmersed={
    emitterSourceLaw:'immersed-source',
    immersedSlabThickness:0.07,
    immersedMomentumGain:0.84,
   };
   runtime.setImmersedSources([
    {
     id:'lamp:1-blue',
     controls:{
      ...baseImmersed,
      immersedSourceEnabled:state.blueEnabled,
      immersedCentreX:blue.pos[0],immersedCentreY:blue.pos[1],immersedCentreZ:blue.pos[2],
      immersedYaw:blueDir.yaw,immersedPitch:blueDir.pitch,
      immersedRadius:0.09,immersedSpeed:0.155,immersedFuel:0.62,immersedTemperature:1.25,
     },
    },
    {
     id:'lamp:2-ribbon',
     controls:{
      ...baseImmersed,
      immersedSourceEnabled:state.ribbonEnabled,
      immersedCentreX:ribbon.pos[0],immersedCentreY:ribbon.pos[1],immersedCentreZ:ribbon.pos[2],
      immersedYaw:ribbonLaunch.yaw,immersedPitch:ribbonLaunch.pitch,
      immersedRadius:0.115,immersedSpeed:0.125,immersedFuel:0.0,immersedTemperature:0.08,
     },
    },
    {
     id:'lamp:3-orange',
     controls:{
      ...baseImmersed,
      immersedSourceEnabled:state.orangeEnabled,
      immersedCentreX:orange.pos[0],immersedCentreY:orange.pos[1],immersedCentreZ:orange.pos[2],
      immersedYaw:orangeDir.yaw,immersedPitch:orangeDir.pitch,
      immersedRadius:0.085,immersedSpeed:0.12,immersedFuel:0.68,immersedTemperature:1.15,
     },
    },
    {
     id:'lamp:4-curl-draft',
     controls:{
      ...baseImmersed,
      immersedSourceEnabled:state.ribbonEnabled&&curl>0.02,
      immersedCentreX:clamp(ribbon.pos[0]+0.24,-0.8,0.85),
      immersedCentreY:clamp(ribbon.pos[1]+1.15,-0.5,2.4),
      immersedCentreZ:ribbon.pos[2],
      immersedYaw:curlDraft.yaw,immersedPitch:curlDraft.pitch,
      immersedRadius:0.28,immersedSpeed:0.19*curl,immersedFuel:0.0,immersedTemperature:0.02,
     },
    },
   ]);

   const thick=clamp(state.ribbonThickness,0.2,2.5);
   runtime.setOpticalParticleNozzles([
    {
     streamId:1,enabled:state.blueEnabled,
     pos:blue.pos,dir:blueDir.dir,right:blue.right,
     rx:0.08,rz:0.08,slab:0.055,birthsPerStep:96,speed:0.74,
     fuel:1.25,heat:0.95,soot:0.0,oxygen:1.25,sootYieldScale:0.0001,thickness:0,
    },
    {
     streamId:2,enabled:state.ribbonEnabled,shape:'ribbon',
     pos:ribbon.pos,dir:ribbonLaunch.dir,right:ribbon.right,
     rx:0.095*Math.sqrt(thick),rz:0.27,slab:0.052,birthsPerStep:Math.round(120*Math.min(1.6,0.65+0.35*thick)),speed:0.56,
     fuel:0.0,heat:0.0,soot:3.4*thick,oxygen:1.0,sootYieldScale:1.0,thickness:0,
    },
    {
     streamId:3,enabled:state.orangeEnabled,
     pos:orange.pos,dir:orangeDir.dir,right:orange.right,
     rx:0.082,rz:0.082,slab:0.054,birthsPerStep:84,speed:0.62,
     fuel:0.95,heat:1.35,soot:1.75,oxygen:0.92,sootYieldScale:2.6,thickness:0,
    },
   ]);
  }

  function persist(){
   updateInputs({
    ...state,
    bluePos:worldToDomain(blueHandle.group.position.toArray()),
    ribbonPos:worldToDomain(ribbonHandle.group.position.toArray()),
    orangePos:worldToDomain(orangeHandle.group.position.toArray()),
   });
  }

  function frameView(preset='full'){
   const {translate,scale}=domainFrame();
   const map=p=>p.map((v,i)=>v*scale+translate[i]);
   if(preset==='off-frustum-blue'){
    // Full 1468x817 canvas has tan(20°)*1.797 ≈ 0.654, with sidebars covering NDC outside [-0.598, +0.571].
    // From E = [0.22, 0.20, 1.15] -> T = [0.34, 0.20, 0]:
    //   - Blue flame right edge (x = -0.45) projects to NDC x ≈ -1.12 < -1.0 (100% outside the WebGPU frustum!)
    //   - Cold smoke ribbon (x = 0.0) projects to NDC x ≈ -0.46 (uncovered left-center, glowing electric blue!)
    //   - Sooty orange flame (x = +0.58) projects to NDC x ≈ +0.31 (uncovered right-center!)
    session.setView({position:map([0.22,0.20,1.15]),target:map([0.34,0.20,0])});
   }else if(preset==='underside-curl'){
    session.setView({position:map([-0.15,-0.02,2.75]),target:map([-0.20,0.48,0])});
   }else{
    session.setView({position:map([0,0.45,4.05]),target:map([0,0.40,0])});
   }
   session.redraw();
   return read();
  }

  const read=()=>{
   const pState=runtime.opticalParticleState?.()??{};
   return {
    state:{...state},
    poses:{
     blue:worldToDomain(blueHandle.group.position.toArray()),
     ribbon:worldToDomain(ribbonHandle.group.position.toArray()),
     orange:worldToDomain(orangeHandle.group.position.toArray()),
    },
    handles:{blue:blueAsset.id,ribbon:ribbonAsset.id,orange:orangeAsset.id},
    lamp:pState.lamp??null,
    nozzles:pState.nozzles??null,
    smokeHandoff:pState.smokeHandoff??null,
    step:runtime.debugState?.()?.simStepCount??0,
    paused:runtime.debugState?.()?.simulationPaused===true,
   };
  };

  try{
   applyPhysicalControls();
   applyParticleSettings();
   runtime.resetOpticalParticles();
   applyNozzlesAndFluidSources();
   frameView('full');
   runtime.setSimulationPaused(false);
  }catch(err){
   await session.dispose();
   throw err;
  }

  const stopFrame=session.onFrame(()=>{
   const key=JSON.stringify([
    blueHandle.group.position.toArray(),blueHandle.group.quaternion.toArray(),
    ribbonHandle.group.position.toArray(),ribbonHandle.group.quaternion.toArray(),
    orangeHandle.group.position.toArray(),orangeHandle.group.quaternion.toArray(),
   ]);
   if(key!==lastPoseKey){
    lastPoseKey=key;
    applyNozzlesAndFluidSources();
   }
   syncPanel();
  });

  const operations={
   read,
   frame:preset=>frameView(preset||'full'),
   selectBurner(which){
    const map={blue:blueAsset.id,ribbon:ribbonAsset.id,orange:orangeAsset.id};
    if(!map[which])throw Error('Expected burner "blue", "ribbon" or "orange"');
    host.scene.select(map[which]);
    return read();
   },
   setBlueFlame(enabled){
    if(typeof enabled!=='boolean')throw Error('Blue flame state must be boolean');
    state={...state,blueEnabled:enabled};
    applyNozzlesAndFluidSources();
    if(!enabled)runtime.quenchOpticalParticleStream(1);
    persist();record({kind:'lamp.blue-flame',enabled});session.redraw();syncPanel();
    return read();
   },
   setOrangeFlame(enabled){
    if(typeof enabled!=='boolean')throw Error('Orange flame state must be boolean');
    state={...state,orangeEnabled:enabled};
    applyNozzlesAndFluidSources();
    if(!enabled)runtime.quenchOpticalParticleStream(3);
    persist();record({kind:'lamp.orange-flame',enabled});session.redraw();syncPanel();
    return read();
   },
   setRibbonSmoke(enabled){
    if(typeof enabled!=='boolean')throw Error('Ribbon smoke state must be boolean');
    state={...state,ribbonEnabled:enabled};
    applyNozzlesAndFluidSources();
    persist();record({kind:'lamp.ribbon-smoke',enabled});session.redraw();syncPanel();
    return read();
   },
   setBluePosition(pos){
    if(!Array.isArray(pos)||pos.length!==3||!pos.every(Number.isFinite))throw Error('Expected [x, y, z] domain coordinates');
    blueHandle.group.position.fromArray(domainToWorld(pos));
    applyNozzlesAndFluidSources();
    persist();record({kind:'lamp.blue-position',pos});session.redraw();syncPanel();
    return read();
   },
   setRibbonCurl(value){
    const v=Number(value);if(!Number.isFinite(v)||v<0||v>1.25)throw Error('Ribbon curl must be in [0, 1.25]');
    state={...state,ribbonCurl:v};
    applyNozzlesAndFluidSources();
    persist();record({kind:'lamp.ribbon-curl',value:v});session.redraw();syncPanel();
    return read();
   },
   setRibbonThickness(value){
    const v=Number(value);if(!Number.isFinite(v)||v<0.2||v>2.5)throw Error('Ribbon thickness must be in [0.2, 2.5]');
    state={...state,ribbonThickness:v};
    applyNozzlesAndFluidSources();
    persist();record({kind:'lamp.ribbon-thickness',value:v});session.redraw();syncPanel();
    return read();
   },
   setLamp(patch={}){
    const prev=state;
    state={...state,...patch};
    try{
     applyPhysicalControls();
     applyParticleSettings();
     applyNozzlesAndFluidSources();
    }catch(err){
     state=prev;
     try{applyPhysicalControls();applyParticleSettings();applyNozzlesAndFluidSources();}catch{}
     throw err;
    }
    persist();record({kind:'lamp.settings',patch});session.redraw();syncPanel();
    return read();
   },
   setPaused(paused){
    if(typeof paused!=='boolean')throw Error('Paused must be boolean');
    runtime.setSimulationPaused(paused);
    session.redraw();syncPanel();
    return read();
   },
   resetPlume(){
    runtime.resetOpticalParticles();
    applyNozzlesAndFluidSources();
    session.redraw();syncPanel();
    return read();
   },
   sampleIllumination:()=>runtime.sampleLampIllumination(),
  };

  const drags=[];
  return {
   read,
   operations,
   snapshotInputs:()=>structuredClone({
    ...state,
    bluePos:worldToDomain(blueHandle.group.position.toArray()),
    ribbonPos:worldToDomain(ribbonHandle.group.position.toArray()),
    orangePos:worldToDomain(orangeHandle.group.position.toArray()),
   }),
   mount({root,document,invoke}){
    const status=document.createElement('p');
    status.setAttribute('role','status');
    status.style.cssText='font:11px ui-monospace,monospace;opacity:.88;margin:4px 0 10px';
    root.append(status);

    const makeSection=title=>{
     const fs=document.createElement('fieldset'),leg=document.createElement('legend');
     leg.textContent=title;
     fs.style.cssText='min-width:0;border:1px solid #444;border-radius:6px;padding:8px;margin:10px 0';
     fs.append(leg);root.append(fs);return fs;
    };

    const burners=makeSection('Streams and native selection');
    const selectBar=document.createElement('div');
    selectBar.style.cssText='display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px';
    for(const [label,which] of [['Select blue burner','blue'],['Select smoke ribbon','ribbon'],['Select orange burner','orange']]){
     const b=document.createElement('button');b.type='button';b.className='btn';b.textContent=label;
     b.title='Select in viewport to move (G) or rotate (R) with native editor gizmos';
     b.onclick=()=>void invoke('selectBurner',which);
     selectBar.append(b);
    }
    burners.append(selectBar);

    const uiBindings=[];
    const addCheck=(parent,label,key,op)=>{
     const row=document.createElement('label'),inp=document.createElement('input');
     inp.type='checkbox';inp.setAttribute('aria-label',label);inp.checked=!!state[key];
     row.style.cssText='display:flex;align-items:center;gap:8px;margin:6px 0;font-size:12px';
     row.append(inp,label);parent.append(row);
     inp.onchange=()=>void invoke(op,inp.checked);
     uiBindings.push(()=>inp.checked=!!state[key]);
    };
    addCheck(burners,'Blue flame active (uncheck to extinguish instantly)','blueEnabled','setBlueFlame');
    addCheck(burners,'Cold smoke ribbon active','ribbonEnabled','setRibbonSmoke');
    addCheck(burners,'Sooty orange flame active','orangeEnabled','setOrangeFlame');

    const addSlider=(parent,label,key,min,max,step,applyFn)=>{
     const row=document.createElement('label'),name=document.createElement('span'),inp=document.createElement('input');
     name.textContent=label;inp.type='number';inp.min=String(min);inp.max=String(max);inp.step=String(step);
     inp.setAttribute('aria-label',label);inp.value=String(state[key]);
     row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 6.5rem;gap:8px;align-items:center;margin:6px 0;font-size:12px';
     row.append(name,inp);parent.append(row);
     if(host.controls?.installNumberDrag)drags.push(host.controls.installNumberDrag({input:inp,grip:name,step}));
     inp.onchange=()=>{const v=Number(inp.value);if(Number.isFinite(v))void applyFn(clamp(v,min,max));};
     uiBindings.push(()=>{if(document.activeElement!==inp&&!inp.classList.contains('scrubbing'))inp.value=Number(state[key]).toFixed(2);});
    };
    addSlider(burners,'Curl ribbon over blue flame','ribbonCurl',0,1.25,0.05,v=>invoke('setRibbonCurl',v));
    addSlider(burners,'Ribbon soot thickness','ribbonThickness',0.2,2.5,0.05,v=>invoke('setRibbonThickness',v));

    const views=makeSection('Camera & frustum tests');
    const viewBar=document.createElement('div');
    viewBar.style.cssText='display:flex;flex-wrap:wrap;gap:4px';
    for(const [label,preset] of [['Full two-flame view','full'],['Blue flame outside frustum','off-frustum-blue'],['Curled underside closeup','underside-curl']]){
     const b=document.createElement('button');b.type='button';b.className='btn';b.textContent=label;
     b.onclick=()=>void invoke('frame',preset);
     viewBar.append(b);
    }
    const clearBtn=document.createElement('button');clearBtn.type='button';clearBtn.className='btn';clearBtn.textContent='Clear plume';
    clearBtn.onclick=()=>void invoke('resetPlume');
    viewBar.append(clearBtn);
    views.append(viewBar);

    const lampSec=makeSection('The LAMP optical integrator');
    addCheck(lampSec,'Use LAMP world lighting','lampEnabled',v=>invoke('setLamp',{lampEnabled:v}));
    const addLampCheck=(label,key)=>{
     const row=document.createElement('label'),inp=document.createElement('input');
     inp.type='checkbox';inp.setAttribute('aria-label',label);inp.checked=!!state[key];
     row.style.cssText='display:flex;align-items:center;gap:8px;margin:6px 0;font-size:12px';
     row.append(inp,label);lampSec.append(row);
     inp.onchange=()=>void invoke('setLamp',{[key]:inp.checked?1:0});
     uiBindings.push(()=>inp.checked=!!state[key]);
    };
    // Fix lampEnabled checkbox handler to pass patch object
    lampSec.querySelector('input[type="checkbox"]').onchange=e=>void invoke('setLamp',{lampEnabled:e.target.checked});
    addLampCheck('Transfer spent smoke to persistent field','smokeHandoff');

    for(const [key,label,choices] of [
     ['lampTransport','Transport',[[1,'3D optical-transfer widening'],[0,'Straight-sweep control']]],
     ['lampSubdivision','Sky directions',[[1,'12 dirs (icosahedron)'],[2,'42 dirs (geodesic 2)'],[3,'92 dirs (geodesic 3)']]],
     ['lampGridWidth','Lighting grid',[[16,'16³'],[32,'32³'],[64,'64³']]],
     ['lampOrders','Scattering orders',[[1,'1st order'],[2,'2nd order']]],
    ]){
     const row=document.createElement('label'),name=document.createElement('span'),sel=document.createElement('select');
     name.textContent=label;sel.setAttribute('aria-label',label);
     for(const [v,txt] of choices){const o=document.createElement('option');o.value=String(v);o.textContent=txt;sel.append(o);}
     sel.value=String(state[key]);
     row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9.5rem;gap:8px;align-items:center;margin:6px 0;font-size:12px';
     row.append(name,sel);lampSec.append(row);
     sel.onchange=()=>void invoke('setLamp',{[key]:Number(sel.value)});
     uiBindings.push(()=>sel.value=String(state[key]));
    }
    addSlider(lampSec,'Lighting domain focus','lampDomainScale',0.25,2.0,0.05,v=>invoke('setLamp',{lampDomainScale:v}));
    addSlider(lampSec,'Scattering albedo','smokeAlbedo',0.05,0.98,0.02,v=>invoke('setLamp',{smokeAlbedo:v}));
    addSlider(lampSec,'Scattered light gain','scatteredGain',0,4,0.05,v=>invoke('setLamp',{scatteredGain:v}));

    syncPanel=()=>{
     for(const fn of uiBindings)fn();
     const r=read(),l=r.lamp;
     status.textContent=l?.effective==='lamp-world-optical-integrator'
      ?`step ${r.step} · LAMP ${l.gridWidth}³ · ${l.directions} dirs · ${l.transport==='3d-optical-transfer-widening'?'widening':'straight'} · order ${l.orders}${r.smokeHandoff?' · smoke '+r.smokeHandoff.shape.join('×'):''}`
      :`step ${r.step} · LAMP off`;
    };
    syncPanel();
   },
   async dispose(){
    stopFrame();
    for(const d of drags)d?.dispose?.();
    blueHandle.dispose();ribbonHandle.dispose();orangeHandle.dispose();
    try{
     if(Number.isFinite(priorEnv))globalThis.kaminosAuthoringParameters?.set?.('@parameter:env-intensity-slider',{value:priorEnv});
     if(lookSelect&&priorLook&&lookSelect.value!==priorLook){
      lookSelect.value=priorLook;
      lookSelect.dispatchEvent(new win.Event('change',{bubbles:true}));
     }
     for(const [el,val] of savedDom){
      if(el.type==='checkbox')el.checked=Boolean(val);
      else el.value=String(val);
      el.dispatchEvent(new win.Event('input',{bubbles:true}));
     }
     runtime.setOpticalParticleNozzles(null);
     if(priorImmersed)runtime.setImmersedSources(priorImmersed);
     else runtime.setImmersedSources([]);
     if(priorReaction&&runtime.setParticleSimulationReaction)try{runtime.setParticleSimulationReaction(priorReaction);}catch{}
     runtime.setOpticalParticles(priorParticles);
     runtime.setSimulationPaused(priorPaused);
    }catch{}
    await session.dispose();
    if(createdFireAdded)try{host.fire.setEnabled(false);}catch{}
   },
  };
 },
};
