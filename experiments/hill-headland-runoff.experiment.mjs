import * as THREE from '../lib/three.core.js';
import {geometry} from './hill-watershed.experiment.mjs';

const id='hill-headland-runoff',title='Hill · runoff below the broken headland';
const stages={initial:'Before the cut',release:'At first release',fall:'Rockfall replay',rest:'Settled pile',pile:'Next runoff · pile in place',control:'Same runoff · pile removed'};
const maps={relief:'Uncolored relief',terrain:'Natural surface',flow:'Runoff concentration',fines:'Deposited fines',difference:'Change in fine storage'};
async function load(action,onSample,signal){
 const worker=new Worker(new URL('./hill-terrain/headland-worker.mjs',import.meta.url),{type:'module'});
 try{return await new Promise((resolve,reject)=>{
  worker.onerror=e=>reject(Error(e.message));
  signal?.addEventListener('abort',()=>reject(signal.reason),{once:true});
  worker.onmessage=({data})=>data.error?reject(Error(data.error)):data.sample?onSample(data):resolve(data);worker.postMessage(action);
 });}finally{worker.terminate();}
}

export default {id,title,async create({host,inputs={}}){
 const source=await load('load'),{ground:g,bodies,account}=source;
 let {fall,pile,control,delta}=source;
 const initialPoses=bodies.map(b=>[...b.position,...b.rotation]);
 let sample=null,running=false,issue=null,activeSolve=null,closed=false;
 const session=await host.scene.open(),root=new THREE.Group();root.name='Headland and receiving hollow';
 const floor=new THREE.Mesh(geometry(g),new THREE.MeshStandardMaterial({vertexColors:true,roughness:.94}));
 floor.receiveShadow=true;root.add(floor);
 const rockMaterial=new THREE.MeshStandardMaterial({color:0x9b7961,roughness:.93});
 const rocks=bodies.map(b=>{
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(b.solid.positions,3));
  geo.setAttribute('normal',new THREE.Float32BufferAttribute(b.solid.normals,3));
  const mesh=new THREE.Mesh(geo,rockMaterial);mesh.name=b.id;mesh.castShadow=mesh.receiveShadow=true;root.add(mesh);return mesh;
 });
 let end=fall?.frames.at(-1).t??0;
 let stage=Object.hasOwn(stages,inputs.stage)?inputs.stage:'pile',map=Object.hasOwn(maps,inputs.map)?inputs.map:'flow';
 if(!fall&&stage!=='initial')stage='release';
 let time=Number.isFinite(inputs.time)?Math.max(0,Math.min(end,inputs.time)):0,replaying=false,sync=()=>{};
 const point=i=>[g.x0+i%g.n*g.dx,g.heights[i],g.z0+Math.floor(i/g.n)*g.dz];
 const frame=kind=>{
  const p=kind==='scar'||!delta?account.focus:point(delta.flow);
  const view=kind==='basin'?{position:[12,12.5,14],target:[-.3,2,0],fov:45}:
   {position:[p[0]+4.4,p[1]+3.3,p[2]+3.5],target:p,fov:45};
  session.setView(view);session.redraw();
 };
 function poseRocks(){
  const t=stage==='release'?0:stage==='fall'?time:end;
  const fixed={t:0,poses:initialPoses},frames=fall?.frames??[fixed],upper=Math.max(0,frames.findIndex(f=>f.t>=t));
  const b=running&&sample?sample:frames[upper],a=running?b:frames[Math.max(0,upper-1)],u=b.t>a.t?(t-a.t)/(b.t-a.t):0;
  const q=new THREE.Quaternion();
  rocks.forEach((rock,i)=>{
   rock.visible=stage!=='initial'&&stage!=='control'&&!(fall&&t===end&&fall.exported[i]);
   if(!rock.visible)return;
   const x=a.poses[i],y=b.poses[i];rock.position.set(...x.slice(0,3)).lerp(new THREE.Vector3(...y.slice(0,3)),u);
   rock.quaternion.fromArray(x,3).slerp(q.fromArray(y,3),u);
  });
 }
 const clay=new THREE.Color(0xb08e69),cover=new THREE.Color(0x828767),water=new THREE.Color(0x296383);
 const fine=new THREE.Color(0xe8bd7a),less=new THREE.Color(0x446e99),more=new THREE.Color(0xd17739),color=new THREE.Color();
 function draw(){
  const pulse=stage==='pile'?pile:stage==='control'?control:null;
  const geo=floor.geometry,p=geo.getAttribute('position'),colors=geo.getAttribute('color');
  for(let i=0;i<g.heights.length;i++){
   const d=pulse?.deposit[i]??0;
   p.setY(i,stage==='initial'?g.initial[i]:g.heights[i]+d);
   color.copy(clay).lerp(cover,1-Math.exp(-(stage==='initial'?g.initialCover[i]:g.cover[i])/.035)).lerp(fine,1-Math.exp(-d/.1));
   if(map==='relief')color.set(0xbcb4a5);
   if(pulse&&map==='flow')color.lerp(water,1-Math.exp(-Math.max(0,pulse.area[i]-.3)/3));
   if(pulse&&map==='fines')color.lerp(fine,1-Math.exp(-d/.025));
   if(pulse&&map==='difference'){
    const change=pile.deposit[i]-control.deposit[i];
    color.set(0xaaa394).lerp(change>0?more:less,1-Math.exp(-Math.abs(change)/.004));
   }
   color.toArray(colors.array,3*i);
  }
  rockMaterial.color.set(map==='relief'?0xbcb4a5:0x9b7961);
  colors.needsUpdate=p.needsUpdate=true;geo.computeVertexNormals();geo.computeBoundingSphere();poseRocks();sync();session.redraw();
 }
 const summary=()=>fall?{bodies:bodies.length,releasedKg:account.sources.cap.coarse,exportedRocks:fall.exported.filter(Boolean).length,
  settledSeconds:end,steps:fall.steps,backend:fall.backend,route:fall.route,pile:pile.sources,control:control.sources,...delta,
  maxExtraDepth:pile.deposit[delta.more]-control.deposit[delta.more],maxDepthLoss:control.deposit[delta.less]-pile.deposit[delta.less],
  peakFlowDifferenceM2:pile.area[delta.flow]-control.area[delta.flow],peakFlowPoint:point(delta.flow)}:{bodies:bodies.length,releasedKg:account.sources.cap.coarse};
 const read=()=>({id,stage,map,time,replaying,running,issue,measuredFall:Boolean(fall),summary:summary(),view:session.readView(),source:running?'live native rockfall':fall?'recorded native rockfall and recomputed shallow runoff':'first release on the prescribed headland'});
 const operations={read,async solve(){
   if(running)throw Error('Fall already running');
   running=true;activeSolve=new AbortController();issue=null;replaying=false;stage='release';sample=null;draw();
   try{
    const result=await load('solve',data=>{sample=data.sample;poseRocks();sync();session.redraw();},activeSolve.signal);
    ({fall,pile,control,delta}=result);end=fall.frames.at(-1).t;stage='pile';
   }catch(error){if(!activeSolve.signal.aborted){issue=error.message;throw error;}}
   finally{running=false;activeSolve=null;sample=null;if(!closed)draw();}
   return read();
  },stopFall(){activeSolve?.abort(Error('Fall stopped'));},recipe:()=>({stage,map,time,view:session.readView()}),
  setStage(value){if(running||!fall&&!['initial','release'].includes(value))throw Error('The rocks must finish falling first');if(!Object.hasOwn(stages,value))throw Error('Unknown headland stage');replaying=false;stage=value;draw();return read();},
  setMap(value){if(!Object.hasOwn(maps,value))throw Error('Unknown runoff map');map=value;draw();return read();},
  seek(t){if(!fall||running||!Number.isFinite(t)||t<0||t>end)throw Error('Time outside rockfall recording');stage='fall';replaying=false;time=t;draw();return read();},
  replay(){if(!fall||running)throw Error('No completed rockfall to replay');stage='fall';time=0;replaying=true;draw();return read();},frame};
 const stop=session.onFrame(({deltaSeconds})=>{
  if(!replaying)return;
  time=Math.min(end,time+deltaSeconds);if(time>=end){stage='rest';replaying=false;}
  poseRocks();sync();session.redraw();
 });
 function dispose(){closed=true;activeSolve?.abort(Error('Headland closed'));stop();floor.geometry.dispose();floor.material.dispose();for(const r of rocks)r.geometry.dispose();rockMaterial.dispose();return session.dispose();}
 try{await session.attach(root,{owned:true,metadata:{label:title,type:'experiment',source:id}});if(inputs.view)session.setView(inputs.view);else frame('reach');draw();}
 catch(e){await dispose();throw e;}
 return {read,operations,dispose,mount({root:panel,document,invoke}){
  const select=(caption,options,op)=>{
   const label=document.createElement('label'),el=document.createElement('select');label.textContent=caption+' ';el.setAttribute('aria-label',caption);
   for(const [key,name] of Object.entries(options)){const opt=document.createElement('option');opt.value=key;opt.textContent=name;el.append(opt);}
   el.addEventListener('change',()=>invoke(op,el.value));label.append(el);panel.append(label);return el;
  };
  const button=(caption,op,...args)=>{const b=document.createElement('button');b.type='button';b.textContent=caption;b.onclick=()=>invoke(op,...args).catch(error=>{issue=error.message;sync();});panel.append(b);return b;};
  const choose=select('History',stages,'setStage'),layer=select('Surface',maps,'setMap');
  const replay=button('Replay fall','replay'),solve=button('Run native rockfall','solve'),cancel=button('Stop fall','stopFall');
  const scrub=document.createElement('input');scrub.type='range';scrub.min=0;scrub.max=end;scrub.step='any';scrub.setAttribute('aria-label','Rockfall time');
  scrub.oninput=()=>invoke('seek',Number(scrub.value));panel.append(scrub);
  button('Frame scar','frame','scar');button('Frame changed reach','frame','reach');button('Frame basin','frame','basin');
  const status=document.createElement('p'),legend=document.createElement('small');panel.append(status,legend);
  const meanings={relief:'Ground, deposit and rock at physical scale.',terrain:'Ground and deposit at physical height.',flow:'Blue shows contributing catchment area. Deeper blue collects more runoff.',fines:'Gold shows where this pulse left fine sediment.',difference:'Pile minus control. Orange gained fines; blue lost fines. Color scale 4 mm.'};
  sync=()=>{
   choose.value=stage;choose.disabled=running;scrub.max=end;scrub.value=time;
   const wet=stage==='pile'||stage==='control';
   layer.value=wet||map==='relief'?map:'terrain';
   for(const opt of choose.options)opt.disabled=!fall&&!['initial','release'].includes(opt.value);
   scrub.disabled=replay.disabled=running||!fall;solve.hidden=running;cancel.hidden=!running;
   for(const opt of layer.options)opt.disabled=!wet&&!['relief','terrain'].includes(opt.value);
   status.textContent=issue??(running?'Solving rockfall · '+(sample?.t??0).toFixed(2)+' s':wet?delta.changedReceivers+' drainage cells changed downstream direction · '+delta.extraStoredAtReceivingCellsKg.toFixed(1)+' kg more fines stored at gaining cells.':
    stage==='release'?bodies.length+' slabs at loss of support.':stage==='initial'?'Resistant bed above a weak stream-cut foot.':bodies.length+' released slabs · '+(stage==='fall'?time:end).toFixed(2)+' s of rockfall');
   legend.textContent=!fall?'Run the native fall to measure the resting pile and route the next pulse.':wet?meanings[map]:'Native convex-solver recording. Drag the time slider to inspect the fall.';
  };sync();
 }};
}};
