import * as THREE from '../lib/three.core.js';
import {bankSurface} from './hill-terrain/bank-surface.mjs';
import {geometry} from './hill-watershed.experiment.mjs';
import {reaches} from './hill-terrain/connected-history.mjs';

const id='hill-connected-headland',title='Hill · headland undercut and retreat';
export default {id,title,async create({host,inputs={}}){
 const session=await host.scene.open(),root=new THREE.Group();
 const floorMat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:1});
 const rockMat=new THREE.MeshStandardMaterial({color:0xb9b2a4,roughness:1});
 const floor=new THREE.Mesh(new THREE.BufferGeometry(),floorMat);floor.receiveShadow=true;root.add(floor);
 const rocks=new Map(),rockGroup=new THREE.Group();root.add(rockGroup);
 let name=Object.hasOwn(reaches,inputs.reach)?inputs.reach:'long',frames=[],current=0,worker=null;
 let pile=inputs.pile==='removed'?'removed':'retained';
 let stageOnly=false,playing=false,elapsed=0,fallSeconds=0,sample=-1;
 let source='',issue='',initial=null,highInitial=null,busy=false,map=inputs.map==='change'?'change':'relief',sync=()=>{},desired=inputs.frame;
 const relief=new THREE.Color(0xb9b2a4),cut=new THREE.Color(0x964f31),fill=new THREE.Color(0x638471),col=new THREE.Color();
 function pose(mesh,p,offset){
  mesh.visible=true;mesh.position.fromArray(p,offset);mesh.quaternion.fromArray(p,offset+3);
 }
 function draw(){
  const e=frames[current];if(!e)return;
  const geo=floor.geometry,p=geo.attributes.position,c=geo.attributes.color;
  const h=bankSurface({...initial.ground,heights:e.heights},e.scar??initial.scar).heights;
  for(let i=0;i<p.count;i++){
   const delta=h[i]-highInitial.heights[i];p.setY(i,h[i]);col.copy(relief);
   if(map==='change')col.lerp(delta<0?cut:fill,1-Math.exp(-Math.abs(delta)/.18));col.toArray(c.array,3*i);
  }
  p.needsUpdate=c.needsUpdate=true;geo.computeVertexNormals();geo.computeBoundingSphere();
  for(const obj of rocks.values())obj.visible=false;
  for(const [i,p] of (e.poses??[]).entries()){
   const measured=sample>=0&&e.motion?.[sample]?.[i+1];
   pose(rocks.get(p[0]),measured||p,measured?0:1);
  }
  session.redraw();sync();
 }
 function show(index){
  current=index;elapsed=0;fallSeconds=0;sample=-1;draw();
 }
 function tick({deltaSeconds}){
  if(!playing)return;
  const e=frames[current],track=e.motion;
  elapsed+=deltaSeconds;
  if(track?.length){
   // Show the initial fall at natural speed and fast-forward the settling tail.
   const time=elapsed<=3?elapsed:3+(elapsed-3)*128;
   const end=track.at(-1)[0];
   while(sample+1<track.length&&track[sample+1][0]<=time)sample++;
   if(sample>=0){
    const [t,...poses]=track[sample];fallSeconds=t;
    poses.forEach((p,i)=>pose(rocks.get(e.poses[i][0]),p,0));
   }
   if(time<end){session.redraw();sync();return;}
  }else if(elapsed<1){session.redraw();return;}
  if(current+1<frames.length)show(current+1);
  else{playing=false;session.redraw();sync();}
 }
 const removeFrame=session.onFrame(tick);
 function add(e,follow){
  if(e.kind==='formation'){
   initial=e;initial.scar=new Uint8Array(e.heights.length);highInitial=bankSurface({...e.ground,heights:e.heights},initial.scar);
   floor.geometry.dispose();floor.geometry=geometry({...highInitial,cover:new Float32Array(highInitial.heights.length)});
  }
  if(e.kind==='deposit')e.scar=frames.at(-1).scar;
  for(const shape of e.shapes??[]){
   const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(shape.vertices,3));geo.computeVertexNormals();
   const mesh=new THREE.Mesh(geo,rockMat);mesh.castShadow=mesh.receiveShadow=true;mesh.name=shape.id;rockGroup.add(mesh);rocks.set(shape.id,mesh);
  }
  frames.push(e);if(follow||frames.length===1)show(frames.length-1);else sync();
 }
 function start(solve=false){
  stageOnly=false;playing=false;elapsed=0;fallSeconds=0;sample=-1;worker?.terminate();
  for(const r of rocks.values()){r.geometry.dispose();rockGroup.remove(r);}
  rocks.clear();frames=[];current=0;initial=null;floor.visible=false;busy=true;issue='';
  source=solve?'Solving on this device':pile==='removed'?'Computing runoff without the loose rocks':'Loading formation';sync();
  const w=new Worker(new URL('./hill-terrain/connected-worker.mjs',import.meta.url),{type:'module'});worker=w;
  function finish(error){
   issue=error||'';busy=false;w.terminate();worker=null;
   if(Number.isInteger(desired)&&frames.length){current=Math.min(frames.length-1,Math.max(0,desired));desired=null;draw();}
   sync();
  }
  w.onerror=e=>{if(worker===w)finish(e.message);};
  w.onmessage=({data})=>{
   if(worker!==w)return;
   if(data.error){finish(data.error);return;}
   if(data.event){if(data.event.kind==='formation')floor.visible=true;add(data.event,solve);}
   if(data.motion&&frames.at(-1)?.kind==='cut')frames.at(-1).motion=data.motion;
   if(data.progress){const p=data.progress;source='Pulse '+p.pulse+' · '+p.t.toFixed(1)+' s of fall · '+p.moving+' moving';sync();}
   if(data.done){stageOnly=Boolean(data.stageOnly);source=data.source;finish();}
  };
  w.postMessage({name,solve,pile});
 }
 function frame(){session.setView({position:[9,8,10],target:[-.3,2,0],fov:48});session.redraw();}
 const read=()=>({id,reach:name,pile,lengthM:reaches[name],frame:current,available:frames.length,kind:frames[current]?.kind,
  pulse:frames[current]?.pulse??0,source,issue,busy,playing,fallSeconds,map,view:session.readView()});
 const ops={read,recipe:()=>({reach:name,pile,frame:current,view:session.readView(),map}),setReach(next){
  if(!Object.hasOwn(reaches,next))throw Error('Unknown reach');desired=current;name=next;start();return read();
 },setPile(next){
  if(!['retained','removed'].includes(next))throw Error('Unknown pile treatment');desired=current;pile=next;start();return read();
 },seek(i){if(!Number.isInteger(i)||i<0||i>=frames.length)throw Error('Stage unavailable');playing=false;show(i);return read();},
 play(){
  if(busy||frames.length<2)throw Error('History unavailable');
  if(current===frames.length-1&&(!frames[current].motion?.length||fallSeconds>=frames[current].motion.at(-1)[0]))show(0);
  playing=true;session.redraw();sync();return read();
 },pause(){playing=false;sync();return read();},
 setMap(v){if(!['change','relief'].includes(v))throw Error('Unknown surface');map=v;draw();return read();},
 solve(){if(pile==='removed')throw Error('Choose the settled pile to run rockfall');if(busy)throw Error('History still loading');desired=null;start(true);return read();},stop(){playing=false;if(worker){worker.terminate();worker=null;source='Stopped · '+source;}busy=false;sync();return read();},frame};
 await session.attach(root,{owned:true,metadata:{label:title,type:'experiment',source:id}});
 if(inputs.view)session.setView(inputs.view);else frame();start();
 return {read,operations:ops,dispose(){playing=false;removeFrame();worker?.terminate();floor.geometry.dispose();floorMat.dispose();rockMat.dispose();for(const r of rocks.values())r.geometry.dispose();return session.dispose();},
 mount({document:d,root:panel,invoke}){
  function select(caption,items,op){
   const label=d.createElement('label'),sel=d.createElement('select');label.textContent=caption+' ';sel.setAttribute('aria-label',caption);
   for(const [value,text] of items){const option=d.createElement('option');option.value=value;option.textContent=text;sel.append(option);}
   sel.onchange=()=>invoke(op,sel.value);label.append(sel);panel.append(label);return sel;
  }
  const reach=select('Undercut',[['short','Short · 2 m'],['long','Long · 10 m']],'setReach');
  const treatment=select('Loose rock',[['retained','Keep the settled pile'],['removed','Remove at release']],'setPile');
  const surface=select('Surface',[['relief','Uncolored relief'],['change','Erosion and fill']],'setMap');
  const range=d.createElement('input');range.type='range';range.setAttribute('aria-label','Runoff history');range.min=0;range.step=1;range.oninput=()=>invoke('seek',Number(range.value));panel.append(range);
  const status=d.createElement('p'),detail=d.createElement('p'),button=d.createElement('button');const play=d.createElement('button');panel.append(play,status,detail,button);
  play.onclick=()=>invoke(playing?'pause':'play');
  button.onclick=()=>invoke(busy?'stop':'solve');
  sync=()=>{
   reach.value=name;treatment.value=pile;surface.value=map;range.max=Math.max(0,frames.length-1);range.value=current;range.disabled=frames.length<2;
   const e=frames[current];status.textContent=issue||source;
   detail.textContent=!e?'':e.kind==='formation'?'Before the first storm':e.kind==='cut'?'Pulse '+e.pulse+' · '+e.checkedPlates+' plates checked · '+e.shapes.length+' detached · '+(e.capKg/1000).toFixed(2)+' t':
    'Pulse '+e.pulse+' · '+e.poses.length+' rocks in the reach · '+e.fines.stored.toFixed(1)+' kg of fine sediment deposited';
   if(e?.kind==='cut'&&fallSeconds>0)detail.textContent='Pulse '+e.pulse+' · rockfall '+fallSeconds.toFixed(2)+' simulated s'+(elapsed>3?' · 128× settling':' · 1×');
   if(map==='change'&&e?.kind==='deposit')detail.textContent+=' · green = fill, rust = erosion';
   play.textContent=playing?'Pause history':stageOnly?'Play stages':'Play history';play.disabled=busy||frames.length<2;
   button.hidden=pile==='removed';button.textContent=busy?'Stop':'Recompute on GPU';
  };sync();
 }};
}};
