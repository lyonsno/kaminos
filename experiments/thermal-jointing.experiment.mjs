import {writeOwnerExperimentAddress} from '../owner-experiment-entry.mjs';
import {sectionThermalHandoff} from './cooling-section/thermal-handoff.mjs';
import {Group,InstancedMesh,BoxGeometry,Matrix4,StorageBufferAttribute,MeshStandardNodeMaterial} from '../lib/three.webgpu.js';
import {storage,wgslFn,instanceIndex,positionLocal,normalLocal,uniform,uint,transformNormalToView} from '../lib/three.tsl.js';
import {createThermalMpm,sameThermalAllocation,thermalConfig,thermalOptions,validateThermalAllocation,PARTICLE_WORDS} from './thermal-jointing/mpm-solver.mjs';

const pointPosition=wgslFn('fn thermal_position(i:u32,p:vec3f,n:f32,d:f32,count:u32,tiled:u32,data:ptr<storage,array<vec4f>,read>)->vec3f {let j=(i%count)*11u;let tile=i/count;let offset=select(vec2f(0),(vec2f(f32(tile%2u),f32(tile/2u))-.5)*vec2f(n,d)*.5,tiled!=0u);let lateral=select(1.,2.,(*data)[j+8u].z==.5);let hx=(*data)[j+2u].w;let widths=select(vec3f(lateral,1.,lateral),vec3f(hx,1.,(*data)[j+4u].w),hx>0.);let F=mat3x3f((*data)[j+2u].xyz,(*data)[j+3u].xyz,(*data)[j+4u].xyz);return ((*data)[j].xyz+F*(p*widths)+vec3f(offset.x,0.,offset.y)-vec3f(3.+n*.25,3.,3.+d*.25))*.25;}');
const pointNormal=wgslFn('fn thermal_normal(i:u32,p:vec3f,data:ptr<storage,array<vec4f>,read>)->vec3f {let j=i*11u;let a=(*data)[j+2u].xyz;let b=(*data)[j+3u].xyz;let c=(*data)[j+4u].xyz;return normalize(mat3x3f(cross(b,c),cross(c,a),cross(a,b))*p);}');
const pointColor=wgslFn('fn thermal_color(i:u32,mode:u32,data:ptr<storage,array<vec4f>,read>)->vec3f {let j=i*11u;let T=clamp((*data)[j+1u].w,0.,1.);let d=1.-(*data)[j+8u].x;let H=(*data)[j+8u].y;if(mode==1u){return mix(vec3f(.035,.22,.8),vec3f(1.,.12,.015),T);}if(mode==2u){return mix(vec3f(.08,.35,.4),vec3f(1.,.035,.008),d);}if(mode==3u){return mix(vec3f(.015,.03,.08),vec3f(1.,.5,.015),1.-exp(-H*20.));}return mix(vec3f(.18,.2,.24),vec3f(.065,.075,.09),d);}');
export default {
 id:'thermal-jointing',title:'Cooling stone — thermal fracture',
 async create({host,inputs={},record,updateInputs}){
  const reference=inputs.sectionHandoff===undefined?null:sectionThermalHandoff(inputs.sectionHandoff);
  const matchedTime=inputs.matchedTime??null;
  if(matchedTime!==null&&(!Number.isFinite(matchedTime)||matchedTime<0))throw Error('Matched time must be finite and nonnegative');
  const referenceTime=matchedTime??reference?.sourceTime??null;
  let config=thermalConfig({...reference?.target,...inputs.material}),playing=false,batch=inputs.batch??2,viewMode=inputs.viewMode??1,disposed=false,pending=null,error=null,last=null;
  if(!Number.isSafeInteger(batch)||batch<1)throw Error('Positive integral batch required');
  if(!Number.isInteger(viewMode)||viewMode<0||viewMode>3)throw Error('Unknown thermal display');
  const session=await host.scene.open(),renderer=host.scene.renderer(),device=renderer?.backend?.device;
  if(!device){await session.dispose();throw Error('Thermal stone requires the shared WebGPU renderer');}
  const root=new Group();root.name='Cooling stone — persistent material';root.position.y=host.scene.ground().height;
  let tiled=inputs.tiled??inputs.material?.periodicXZ??false;
  let tileControl,periodControl,patternControl;
  let solver,attribute,mesh,asset,status,playButton,viewControl,boxControl,baseControl,debounce,draft={},controls=[],fields=[],stop;
  let toCheckpoint=false,checkpointButton,matchLink;
  const remaining=()=>referenceTime===null?0:Math.round((referenceTime-(last?.time??0))/config.dt);
  const checkpoint=()=>(last?.completedSteps??0)+remaining();
  const mode=uniform(viewMode,'uint'),tileMode=uniform(0,'uint');
  const persist=()=>updateInputs?.({material:thermalOptions(config),batch,viewMode,tiled,...(reference?{sectionHandoff:reference.input}:{}),...(matchedTime===null?{}:{matchedTime})});
  const release=()=>{
   solver?.dispose();
   if(attribute)renderer._attributes.delete(attribute);
   if(mesh){root.remove(mesh);mesh.geometry.dispose();mesh.material.dispose();mesh.dispose();}
   solver=null;mesh=null;attribute=null;
  };
  const create=async(next)=>{
   validateThermalAllocation(device,next);
   const nextAttribute=new StorageBufferAttribute(new Float32Array(next.count*PARTICLE_WORDS),4);
   nextAttribute.name='Thermal persistent material state';
   let nextSolver;
   let nextMesh;
   try{
    renderer._attributes.update(nextAttribute,3);
    const buffer=renderer.backend.get(nextAttribute).buffer;
    nextSolver=await createThermalMpm({device,options:thermalOptions(next),particleBuffer:buffer});
    const state=await nextSolver.status();
    if(state.fault)throw Error(state.fault);
    const data=storage(nextAttribute,'vec4',next.count*11).toReadOnly();
    const material=new MeshStandardNodeMaterial({roughness:.85,metalness:0});
    material.positionNode=pointPosition({i:instanceIndex,p:positionLocal,n:uniform(next.particlesPerAxis),d:uniform(next.depthPoints),count:uint(next.count),tiled:tileMode,data});
    material.normalNode=transformNormalToView(pointNormal({i:instanceIndex.mod(uint(next.count)),p:normalLocal,data}));
    material.colorNode=pointColor({i:instanceIndex.mod(uint(next.count)),mode,data});
    nextMesh=new InstancedMesh(new BoxGeometry(.49,.49,.49),material,next.count*(next.periodicXZ?4:1));
    nextMesh.name='Thermal material cells';nextMesh.frustumCulled=false;
    const identity=new Matrix4();for(let i=0;i<nextMesh.count;i++)nextMesh.setMatrixAt(i,identity);
    tileMode.value=Number(tiled&&next.periodicXZ);nextMesh.count=next.count*(tileMode.value?4:1);
    nextMesh.instanceMatrix.needsUpdate=true;nextMesh.castShadow=true;nextMesh.receiveShadow=true;
    release();
    config=next;attribute=nextAttribute;solver=nextSolver;mesh=nextMesh;last=state;
   }catch(e){
    nextSolver?.dispose();renderer._attributes.delete(nextAttribute);
    if(nextMesh){nextMesh.geometry.dispose();nextMesh.material.dispose();nextMesh.dispose();}
    throw e;
   }
   root.add(mesh);error=null;session.redraw();
  };
  const read=()=>({...last,...solver?.read(),objectId:asset?.id,playing,pending:!!pending,error,batch,viewMode,tiled:Boolean(tiled&&config.periodicXZ),
   representation:'GPU-deformed material-point cells; experimental normalized solid, uncalibrated for basalt',
   continuation:'Inputs retain the starting recipe. Downloaded snapshots retain evolved material points; reloading a snapshot is not implemented.',
   view:session.readView(),sectionHandoff:reference?.input??null,sectionCheckpoint:referenceTime===null?null:checkpoint(),matchedTime});
  const sync=()=>{
   const wallStops=Object.values(last?.wallStops??{}).reduce((total,count)=>total+count,0);
   const floorStops=config.floor&&!config.fixedBase?` · ${last?.floorStops??0} floor stops since reset`:'';
   if(status)status.textContent=error??((pending?'Advancing · ':playing?'Live · ':'Paused · ')+(last?.completedSteps??0)+' material steps · t '+(last?.time??0).toFixed(3)+' normalized · Δt '+config.dt+' per step · '+(last?.splitNodes??0)+' split grid nodes · '+wallStops+' wall stops since reset'+floorStops);
   if(playButton)playButton.textContent=playing?'Pause':'Run';
   if(checkpointButton)checkpointButton.disabled=remaining()<=0;
   if(matchLink){
    matchLink.hidden=!config.planeStrain||playing||!!pending||!!error||Object.keys(draft).length>0;
    if(matchLink.hidden)matchLink.removeAttribute('href');
    else{
     const section=config.depthPoints===1;
     matchLink.textContent=section?'Open matched slab':'Open matched section';
     matchLink.href=writeOwnerExperimentAddress(matchLink.ownerDocument.URL,{
      id:'thermal-jointing',inputs:{material:{...thermalOptions(config),transversePoints:section?6:1},
       batch,viewMode,matchedTime:last?.time??0},
     });
    }
   }
   if(viewControl)viewControl.value=String(viewMode);
   if(boxControl){boxControl.checked=config.boxWalls;boxControl.disabled=config.periodicXZ||config.fineLayers>0;}
   if(periodControl)periodControl.checked=config.periodicXZ;
   if(patternControl){patternControl.checked=config.periodicPattern||config.periodicXZ;patternControl.disabled=config.periodicXZ;}
   if(tileControl){tileControl.checked=!!(tiled&&config.periodicXZ);tileControl.disabled=!config.periodicXZ;}
   if(baseControl)baseControl.value=config.fixedBase?'pinned':config.floor?'floor':'free';
   for(const [field,key,factor,loading] of fields){
    if(key.startsWith('window'))field.disabled=!config.periodicXZ;
    if(loading)field.closest('label').style.display=(loading==='front')===(config.frontSpeed>0)?'':'none';
    if(field.ownerDocument.activeElement!==field&&!(key in draft))field.value=String(key==='batch'?batch:config[key]*factor);
   }
  };
  async function advance(steps){
   if(disposed)throw Error('Thermal scene disposed');if(pending)throw Error('Thermal advancement already in progress');if(error)throw Error(error);
   solver.advance(steps);
   const work=solver.status();pending=work;sync();
   try{last=await work;if(last.fault)throw Error(last.fault);return read();}
   catch(e){error=e.message;playing=false;throw e;}
   finally{pending=null;session.redraw();sync();}
  }
  async function restart(patch){
   playing=false;toCheckpoint=false;
   while(pending)await pending.catch(()=>{});
   if(disposed)throw Error('Thermal scene disposed');
   solver.reset(patch);config=solver.config;
   pending=solver.status();
   try{last=await pending;if(last.fault)throw Error(last.fault);error=null;}
   finally{pending=null;sync();session.redraw();}
  }
  const operations={
   read,frame(){
    const width=config.particlesPerAxis*.125,height=config.heightPoints*.125;
    const repeats=tiled&&config.periodicXZ?2:1;
    const span=Math.max(width*repeats,height,config.depthPoints*.125*repeats);
    if(config.planeStrain&&config.depthPoints===1){
     const y=height*.5+root.position.y;
     return session.setView({position:[0,y,span*2.15],target:[0,y,0]});
    }
    // Leave room on the side where an initially leaning pillar can land.
    const x=Math.sign(config.initialLeanDegrees)*height*.4;
    return session.setView({position:[x+span*2,span*1.3+height*.5+root.position.y,span*2.4],target:[x,height*.5+root.position.y,0]});
   },
   tile(value){
    if(typeof value!=='boolean'||(value&&!config.periodicXZ))throw Error('A 2 × 2 repeat requires periodic horizontal neighbors');
    tiled=value;tileMode.value=Number(value);mesh.count=config.count*(value?4:1);
    persist();operations.frame();sync();session.redraw();return read();
   },
   play(value){if(typeof value!=='boolean')throw Error('Boolean playback required');if(error&&value)throw Error(error);toCheckpoint=false;playing=value;sync();session.redraw();return read();},
   async runToSection(){
    while(pending)await pending;
    if(disposed)throw Error('Thermal scene disposed');
    if(error)throw Error(error);
    const steps=remaining();
    if(!Number.isSafeInteger(steps))throw Error('Section checkpoint exceeds representable 3D steps.');
    if(steps<=0)return read();
    toCheckpoint=true;playing=true;sync();session.redraw();return read();
   },
   advance:({steps=1}={})=>advance(steps),
   async reset(){
    await restart();
    record({kind:'thermal.reset',effective:read()});return read();
   },
   async setOptions(patch){
    while(pending)await pending.catch(()=>{});
    if(disposed)throw Error('Thermal scene disposed');
    const next=thermalConfig({...thermalOptions(config),...patch});
    if(next.planeStrain&&Object.keys(patch).every(key=>next[key]===config[key])){
     sync();return read();
    }
    if(!sameThermalAllocation(next,config)){
     playing=false;pending=create(next);sync();
     try{await pending;operations.frame();}
     finally{pending=null;sync();}
    }else if(next.planeStrain||next.periodicPattern!==config.periodicPattern||next.initialLeanDegrees!==config.initialLeanDegrees||next.starterDepth!==config.starterDepth||next.gridPhase!==config.gridPhase){
     await restart(patch);
    }else{solver.setOptions(patch);config=next;}
    persist();record({kind:'thermal.material',effective:thermalOptions(config)});sync();session.redraw();return read();
   },
   display(value){if(!Number.isInteger(value)||value<0||value>3)throw Error('Unknown thermal display');viewMode=value;mode.value=value;persist();sync();session.redraw();return read();},
   batch(value){if(!Number.isSafeInteger(value)||value<1)throw Error('Positive integral batch required');batch=value;persist();sync();return read();},
   async snapshot(){playing=false;while(pending)await pending.catch(()=>{});const work=solver.snapshot();pending=work;sync();try{const result=await work;return {schema:'kaminos.thermal-material.v0',...result,particles:Array.from(result.particles)};}finally{pending=null;sync();}}
  };
  const gpuFault=e=>{error=e.error.message;playing=false;sync();};device.addEventListener('uncapturederror',gpuFault);
  try{
   await create(config);asset=await session.attach(root,{owned:true,metadata:{label:root.name,source:'thermal:phase-field-mpm.v0',type:'experiment'}});operations.frame();
   if(reference)record({kind:'thermal.section-handoff',source:reference.input,effective:thermalOptions(config)});
   stop=session.onFrame(()=>{
    if(!playing||pending||error||disposed)return;
    const steps=toCheckpoint?Math.min(batch,remaining()):batch;
    if(steps>0)advance(steps).catch(e=>record({kind:'thermal.fault',error:e.message}));
    else operations.play(false);
   });
  }catch(e){release();device.removeEventListener('uncapturederror',gpuFault);await session.dispose();throw e;}
  return {read,operations,mount({root:panel,document,invoke}){
   const intro=document.createElement('p');
   intro.textContent=config.planeStrain
    ? (config.depthPoints===1
      ? 'Plane-strain section. Tune one grid layer with the 3D material law. Material edits restart the comparison.'
      : 'Constrained periodic slab. The full stencil repeats through the depth, with transverse strain held at zero.')
    : 'Cool the top of a hot solid. Use Temperature and Damage to compare the cooling front with the damage bands.';
   panel.append(intro);
   const failed=e=>{error=e.message;playing=false;sync();};
   const button=(title,operation,arg)=>{const b=document.createElement('button');b.textContent=title;b.onclick=()=>invoke(operation,typeof arg==='function'?arg():arg).catch(failed);panel.append(b);return b;};
   playButton=button('Run','play',()=>!playing);button('Advance 20 steps','advance',{steps:20});button('Reset hot solid','reset');button('Frame stone','frame');
   if(config.planeStrain){
    matchLink=document.createElement('a');
    matchLink.className='owner-experiment-launch';matchLink.target='_blank';matchLink.rel='noopener';
    panel.append(matchLink);
   }
   if(matchedTime!==null){
    const note=document.createElement('p');
    note.textContent=`Matched comparison at t ${matchedTime.toFixed(3)}. This run starts hot.`;
    panel.append(note);
    if(matchedTime>0)checkpointButton=button('Run to matched time','runToSection');
   }else if(reference){
    const note=document.createElement('p');
    note.textContent=`From Cooling Section · Reference t ${reference.sourceTime.toFixed(3)} · The transferred recipe starts intact with open sides.`;
    panel.append(note);
    if(reference.input.steps>0)checkpointButton=button('Run to section checkpoint','runToSection');
   }
   viewControl=document.createElement('select');viewControl.setAttribute('aria-label','Material view');
   for(const [i,name] of ['Stone','Temperature','Damage','Tensile history'].entries()){
    const option=document.createElement('option');option.value=i;option.textContent=name;viewControl.append(option);
   }
   viewControl.onchange=()=>invoke('display',Number(viewControl.value)).catch(failed);panel.append(viewControl);
   const field=(title,key,step,min,help,factor=1,max,loading)=>{
    const label=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');grip.textContent=title;
    input.type='number';if(min!==undefined)input.min=String(min);input.step='any';input.className='transform-input';input.setAttribute('aria-label',title);label.append(grip,input);panel.append(label);fields.push([input,key,factor,loading]);
    if(max!==undefined)input.max=String(max);
    controls.push(host.controls.installNumberDrag({input,grip,step}));
    grip.title=help;
    input.title=help+' · '+input.title;
    input.setAttribute('aria-description',help);
    input.oninput=()=>{
     if(!input.value.trim()||!input.validity.valid)return;const value=Number(input.value)/factor;if(!Number.isFinite(value))return;
     if(key==='batch'){invoke('batch',value).catch(failed);return;}
     draft[key]=value;if(key==='fineLayers'&&value>0)draft.boxWalls=false;clearTimeout(debounce);sync();if(status)status.textContent='Pending material settings…';
     debounce=setTimeout(()=>{const patch=draft;draft={};invoke('setOptions',patch).catch(failed);},140);
    };
   };
   field('Contraction (%)','contraction',.2,0,'Free shortening over the full hot-to-cold temperature range, before restraint.',100);
   field('Surface cooling','cooling',.2,0,'Rate at which the original top layer exchanges heat with the cold environment.',1,undefined,'diffusion');
   field('Surface cooling variation (%)','coolingVariation',1,0,'Spread of cooling rates across the exposed top. Zero exposes every point equally.',100,100,'diffusion');
   field('Cooling pattern frequency','exposureScale',.05,.000001,'Spatial frequency of surface exposure per grid cell. Halving this doubles the width of each cooling patch.',1,undefined,'diffusion');
   field('Cooling pattern X offset','exposureOffsetX',.1,undefined,'Shift the sampling window along X within the cooling pattern.',1,undefined,'diffusion');
   field('Cooling pattern Z offset','exposureOffsetZ',.1,undefined,'Shift the sampling window along Z within the cooling pattern.',1,undefined,'diffusion');
   if(!config.planeStrain)field('Grid phase (cells, restarts)','gridPhase',.05,0,'Move the entire specimen equally along X and Z relative to the transfer grid. The cooling pattern stays attached to the stone.',1,1);
   field('Heat diffusivity','diffusivity',.05,0,'Rate at which heat spreads between neighboring material points. Very high values exceed the stable timestep.',1,undefined,'diffusion');
   field('Matched front speed','frontSpeed',.04,.0001,'Depth advanced per normalized time unit by the prescribed cooling front.',1,undefined,'front');
   field('Matched front thickness','frontThickness',.04,.0001,'Thickness of the prescribed transition from cold to hot, in model lengths.',1,undefined,'front');
   field('Fracture toughness','toughness',.001,.000001,'Resistance to damage from tension. Lower values let damage grow under smaller loads.');
   field('Damage onset','damageOnset',.01,0,'Peak tensile energy required before local damage starts. Strength variation shifts this threshold.');
   if(config.planeStrain)field('Starter cut depth','starterDepth',.1,0,
    'Depth of the centered top cut, in material units. Editing it restarts the specimen.');
   field('Damage length','length',.025,.000001,'Length over which damage spreads, in mechanical grid cell widths. This sets the width of the damage band.');
   field('Strength variation (%)','variation',1,0,'Amplitude of the spatial variation in fracture resistance.',100);
   field('Damping','damping',.01,0,'Rate of velocity decay per normalized time unit. Higher values settle motion faster.');
   field('Gravity (downward)','gravity',.05,0,'Downward acceleration in normalized model units.');
   field('Initial lean (°, restarts)','initialLeanDegrees',.25,-90,'Tilt the starting material points over their low edge while the simulation floor stays level. Positive leans toward +X.',1,90);
   field('Phase iterations','phaseIterations',1,1,'Solver iterations for the damage field per material step. More iterations propagate corrections farther without advancing time.');
   field('Steps per batch','batch',1,1,'Steps submitted before the next status update. Lower values return control sooner. See the status line for time per step.');
   field('Width (points, restarts)','particlesPerAxis',1,4,config.planeStrain?'Material points across the section. Increasing this preserves the transverse depth and point spacing.':'Material points along each horizontal edge. Increasing this makes the slab wider at the same point spacing.');
   field('Thickness (points, restarts)','thicknessPoints',1,0,'Material points from bottom to top. Zero matches the width.');
   if(!config.planeStrain){
    field('Fine top layers (0 = full depth; restarts)','fineLayers',1,0,'Keep this many upper material layers at full resolution. Zero applies the upper resolution through the full depth. Deeper rock has twice the horizontal particle and grid spacing. The layer boundary stays at its starting height.');
    field('Refinement width (cells; restarts)','windowCells',1,0,'Halve lateral pitch in the upper layer, or through the full depth when Fine top layers is zero. Requires a periodic slab. The two strips crossing the square refine along one axis.');
    field('Window start X (cells; restarts)','windowX',1,0,'Reference position in grid cells from the left edge.');
    field('Window start Z (cells; restarts)','windowZ',1,0,'Reference position in grid cells from the front edge.');
    patternControl=document.createElement('input');patternControl.type='checkbox';
    patternControl.onchange=()=>invoke('setOptions',{periodicPattern:patternControl.checked}).catch(failed);
    const pattern=document.createElement('label');pattern.append(patternControl,' Tileable cooling and strength (restarts)');pattern.title='Use matching material and cooling fields for the finite and periodic specimens.';panel.append(pattern);
    periodControl=document.createElement('input');periodControl.type='checkbox';
    periodControl.onchange=()=>invoke('setOptions',{periodicXZ:periodControl.checked,periodicPattern:true,boxWalls:false,...(!periodControl.checked?{windowCells:0}:{})}).catch(failed);
    const label=document.createElement('label');label.append(periodControl,' Periodic X/Z (restarts)');label.title='Join opposite sides for heat, motion, and damage with a fixed horizontal period.';panel.append(label);
    tileControl=document.createElement('input');tileControl.type='checkbox';tileControl.onchange=()=>invoke('tile',tileControl.checked).catch(failed);
    const repeat=document.createElement('label');repeat.append(tileControl,' Show 2 × 2 repeat');panel.append(repeat);
   }
   field('Grid padding (cells, restarts)','gridPadding',1,0,'Extra grid space on every side. Open motion can continue while all material transfer neighborhoods remain in that space.');
   boxControl=document.createElement('input');boxControl.type='checkbox';
   boxControl.onchange=()=>invoke('setOptions',{boxWalls:boxControl.checked}).catch(failed);
   const boxLabel=document.createElement('label');
   boxLabel.title=config.planeStrain
    ? 'Stop outward motion at the four in-plane faces of the original specimen. The transverse direction is periodic.'
    : 'Stop outward motion at the six faces of the original box. The faces stay in place when grid padding changes.';
   boxControl.setAttribute('aria-description',boxLabel.title);boxLabel.append(boxControl,' Box walls');panel.append(boxLabel);
   baseControl=document.createElement('select');baseControl.setAttribute('aria-label','Base support');
   baseControl.title='Pinned holds the lower grid layers in all directions. Sliding floor stops downward motion there and allows lift, with adjustable friction while in contact.';
   for(const [value,name] of [['pinned','Pinned'],['floor','Sliding floor'],['free','Free']]){
    const option=document.createElement('option');option.value=value;option.textContent=name;baseControl.append(option);
   }
   baseControl.onchange=()=>invoke('setOptions',{fixedBase:baseControl.value==='pinned',floor:baseControl.value==='floor'}).catch(failed);
   const baseLabel=document.createElement('label');baseLabel.append('Base support',baseControl);panel.append(baseLabel);
   field('Floor friction','floorFriction',.025,0,'Friction at the sliding floor. Zero allows free slip. Higher values resist sliding while the floor pushes up.');
   button('Save material state','snapshot').onclick=()=>invoke('snapshot').then(result=>{const url=URL.createObjectURL(new Blob([JSON.stringify(result)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='thermal-material.json';a.click();URL.revokeObjectURL(url);}).catch(failed);
   status=document.createElement('p');status.setAttribute('role','status');status.style.cssText='white-space:normal;overflow-wrap:anywhere;min-width:0;max-width:100%;box-sizing:border-box';panel.append(status);sync();
  },async dispose(){disposed=true;playing=false;clearTimeout(debounce);stop?.();for(const c of controls)c?.dispose();await pending?.catch(()=>{});device.removeEventListener('uncapturederror',gpuFault);release();await session.dispose();}};
 }
};
