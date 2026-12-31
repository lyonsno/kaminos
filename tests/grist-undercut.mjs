// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {basaltSeed,basaltAreaTargets} from '../earth-gpu/basalt-seed.mjs';
import {bakeJunctionFront} from '../earth-gpu/junction-front.mjs';
import {frontSurface} from '../earth-gpu/junction-section.mjs';
import {undercutCoast} from '../earth-gpu/coastal-undercut.mjs';
import experiment from '../experiments/grist-basalt-front.experiment.mjs';
import {weatherCoast} from '../earth-gpu/coastal-wear.mjs';

const band=(s,id,wall)=>s.coast.bands.find(b=>b.id===id&&b.wall===wall).spans;
const stone=(s,id)=>s.positions.subarray(9*s.columns[4*id],9*(s.columns[4*id]+s.columns[4*id+1]));
function volume(p){
 let v=0;
 for(let i=0;i<p.length;i+=9){
  const [a,b,c,d,e,f,g,h,j]=p.subarray(i,i+9);
  v+=a*(e*j-f*h)+b*(f*g-d*j)+c*(d*h-e*g);
 }
 return Math.abs(v/6);
}

function closed(xyz){
 const edges=new Map();
 const point=i=>[0,1,2].map(k=>Math.round(xyz[i+k]*1e5)).join(',');
 for(let i=0;i<xyz.length;i+=9)for(let k=0;k<3;k++){
  const a=point(i+3*k),b=point(i+3*((k+1)%3));
  if(a===b)continue;
  const edge=a<b?a+'|'+b:b+'|'+a;
  edges.set(edge,(edges.get(edge)??0)+(a<b?1:-1));
 }
 assert.deepEqual([...edges].filter(([,balance])=>balance),[],'every edge must have its opposite');
}

test('the undercut breaks through one end of wall 24 and the next crest erodes only the exposed part',async()=>{
 await withKaminosGpu(async({device})=>{
  const history=await bakeJunctionFront(device,basaltSeed,{steps:280,sidePreference:.45,targetAreas:basaltAreaTargets(basaltSeed,.55)});
  const source=frontSurface(basaltSeed,history,{undercut:true,identities:true});
  const run=(storm,s=source)=>weatherCoast(device,s,{undercut:true,storm,bearing:270,spacing:1});
  const developed=await run(18);
  assert.ok(Array.isArray(developed.coast.bands),'a single plane has no spatially resolved ledge');
  const when=Math.min(...band(developed,4,24).filter(p=>p.broken).map(p=>p.broken));
  assert.ok(Number.isFinite(when)&&when>1,'a flake must actually reach the sheltered joint');
  const before=await run(when-1),broken=await run(when),after=await run(when+1);
  assert.equal(broken.coast.columns.length,16);
  assert.ok(band(before,4,21).some(p=>p.notch>.06&&!p.broken));
  assert.ok(broken.fragments.some(f=>f.id===4&&f.wave===when&&volume(f.positions)>.001));
  assert.ok(volume(stone(broken,4))<volume(stone(before,4))-.001);
  assert.deepEqual(stone(broken,8),stone(source,8));
  const shelter=band(broken,4,24).slice().reverse(),damage=band(after,8,24);
  assert.ok(damage.some(p=>p.dose>0)&&damage.some(p=>p.dose===0),'part of the ledge must remain sheltered');
  damage.forEach((p,i)=>{
   assert.equal(p.dose>0,!!shelter[i].broken);
   assert.equal(p.flux,p.unshieldedFlux);
  });
  assert.ok(volume(stone(after,8))<volume(stone(broken,8))-1e-6);
  // Look for the actual recessed vertex and for the uncut wall at the
  // far end, independently of reported exposure or the rear volume.
  const w=source.belts.findIndex((r,i)=>r.id===8&&source.shoreRims[i*16+7]===24);
  const {outer,center,next,depth}=source.belts[w],other=source.belts[next].outer;
  for(const k of [1,14]){
   const {notch}=damage[k];
   assert.equal(notch>0,k===1);
   const edge=outer.map((x,j)=>x+(other[j]-x)*k/damage.length);
   const width=Math.hypot(edge[0]-center[0],edge[2]-center[2]);
   const at=j=>edge[j]+(center[j]-edge[j])*notch/width;
   const mesh=stone(after,8);
   assert.ok(mesh.some((x,i)=>i%3===0&&Math.abs(x-at(0))<1e-5&&Math.abs(mesh[i+2]-at(2))<1e-5
    &&Math.abs(mesh[i+1]-center[1]+.575*depth)<.05*depth),'wrong end of the ledge moved');
  }
  const flake=broken.fragments.find(f=>f.id===4);
  closed(flake.positions);closed(stone(broken,4));closed(stone(after,8));
  const almost=await run(when-.0001);
  assert.ok(Math.abs(volume(stone(almost,4))-volume(stone(broken,4))-volume(flake.positions))<1e-5);
  const flying=await run(when+.25);
  const piece=flying.fragments.find(f=>f.piece===flake.piece);
  assert.ok(Math.abs(piece.volume-volume(flake.positions))<1e-6,'volume of the departing mesh');
  assert.ok(piece.inFlight&&piece.offset[1]>0&&Math.hypot(...piece.offset)>.04);
  assert.deepEqual(piece.positions,flake.positions);
  assert.deepEqual(stone(flying,8),stone(source,8));
  assert.equal(after.fragments.find(f=>f.piece===flake.piece).inFlight,false);
  const part=broken.fragments.find(f=>f.id===4);
  assert.ok(Math.hypot(...part.offset)>.04,'whole crest must show the separation');
  assert.ok(part.mass>0&&Math.abs(part.mass-part.volume)<1e-6);
  assert.ok(part.center.every((v,k)=>v>=Math.min(...part.positions.filter((_,i)=>i%3===k))&&v<=Math.max(...part.positions.filter((_,i)=>i%3===k))));
  assert.ok(part.inertia[0]>0&&part.inertia[4]>0&&part.inertia[8]>0);
  assert.ok(Math.hypot(...part.impulse)>0&&Math.abs(Math.hypot(...part.orientation)-1)<1e-5);
  assert.notDeepEqual(part.orientation,piece.orientation);
  assert.deepEqual(developed.fragments.find(f=>f.piece===part.piece).positions,part.positions);
  assert.ok(band(developed,4,21).some(p=>p.recession>0),'the stump must keep wearing after the lip breaks');
  assert.ok(volume(stone(developed,4))<volume(stone(broken,4))-1e-5);
  closed(stone(developed,4));
  assert.ok(band(before,4,21).some(p=>p.foot>0&&p.foot<p.notch),'erosion reaches multiple depths');
  // The secondary loss must come from loading the rear bank.
  const rearBreak=await run(20);
  const second=rearBreak.fragments.find(f=>f.id===8&&f.wave===20);
  assert.ok(second?.inFlight);
  closed(second.positions);closed(stone(rearBreak,8));
  assert.deepEqual(band(after,8,24).flatMap((s,i)=>s.flux?[i]:[]),[0,1,2]);
  const held={...source,shoreRims:source.shoreRims.slice()};
  for(let j=source.columns[34];j<source.columns[34]+source.columns[35];j++){
   if(held.shoreRims[j*16+3]===4)held.shoreRims[j*16+3]=-1;
  }
  const control=await run(when+1,held);
  assert.deepEqual(stone(control,4),stone(after,4));
  assert.deepEqual(stone(control,8),stone(source,8));
  assert.deepEqual((await run(when)).positions,broken.positions);
  // Project the same exchange highlight onto the replacement cap.
  const highlight={closed:[4,8],opened:[],wall:24};
  const marked=frontSurface(basaltSeed,history,{undercut:true,highlight});
  const exposed=await run(when+1,marked);
  const offset=exposed.columns[32]*9;
  const cap=exposed.colors.subarray(offset,9*(exposed.columns[32]+exposed.columns[33]));
  assert.ok(cap.some((r,i)=>i%3===0&&Math.abs(r-.75*1.13)<1e-5&&Math.abs(cap[i+1]-.23*1.13)<1e-5),
   'the exposed cap has lost the warm exchange color');
 });
});

test('Workbench shows the detached stone, replays the opening and can switch back to planar wear',async()=>{
 await withKaminosGpu(async({device})=>{
  let tile,saved;
  const session={redraw(){},setView(){},readView(){},dispose(){},attach(group){tile=group.children[0];return {id:'stone'};}};
  const host={scene:{open:async()=>session,select(){},renderer:()=>({backend:{device}})}};
  const scene=await experiment.create({host,inputs:{mode:'Column identity',bearing:270,storm:12.25},record(){},updateInputs:s=>{saved=s;}});
  try{
   const position=()=>tile.geometry.getAttribute('position').array;
   const old=position();
   const flight=await scene.operations.configure({undercut:true});
   assert.equal(flight.coast.model,'undercut');
   assert.ok(flight.coast.fragments.some(f=>f.id===4&&f.inFlight));
   const inAir=position(),setup=saved;
   const loose=tile.children.find(child=>child.userData.body?.id===4);
   assert.ok(loose?.visible&&loose.geometry.attributes.position.count>0);
   const {center,offset}=loose.userData.body;
   assert.deepEqual(loose.position.toArray(),center.map((v,k)=>v+offset[k]));
   assert.equal(setup.undercut,true);
   await scene.operations.configure({storm:12.5});
   assert.deepEqual(position(),inAir,'a moving chip must have its own mesh');
   const body=tile.children.find(child=>child.userData.body?.id===4);
   assert.ok(body&&!body.visible&&body.userData.body.mass>0,'preserve the exported fragment');
   await scene.operations.configure({storm:0});
   await scene.operations.configure({storm:setup.storm});
   assert.deepEqual(position(),inAir);
   const reverse=await scene.operations.configure({bearing:90});
   assert.notDeepEqual(reverse.coast.chippedColumns,flight.coast.chippedColumns);
   assert.notDeepEqual(reverse.coast.fragments,flight.coast.fragments);
   await scene.operations.configure({bearing:270,undercut:false});
   assert.deepEqual(position(),old);
   const reopened=await experiment.create({host,inputs:JSON.parse(JSON.stringify(setup)),record(){},updateInputs(){}});
   try{
    assert.deepEqual(reopened.read().coast.fragments,flight.coast.fragments);
    assert.deepEqual(position(),inAir);
   }finally{await reopened.dispose();}
  }finally{await scene.dispose();}
 });
});

test('reject invalid forcing and incomplete shelter data before GPU upload',async()=>{
 await withKaminosGpu(async({device})=>{
  const history=await bakeJunctionFront(device,basaltSeed,{steps:280,sidePreference:.45,targetAreas:basaltAreaTargets(basaltSeed,.55)});
  const rock=frontSurface(basaltSeed,history,{undercut:true});
  const settings={undercut:true,storm:1,bearing:270,spacing:1};
  for(const field of ['shoreRims','shoreWalls','collars']){
   await assert.rejects(weatherCoast(device,{...rock,[field]:rock[field].slice(1)},settings),/rim/);
  }
  for(const invalid of [{storm:-1},{bearing:NaN},{spacing:0}]){
   await assert.rejects(undercutCoast(device,rock,{...settings,...invalid}),/forcing/);
  }
  const cycle=rock.belts.slice();cycle[1]={...cycle[1],next:1};
  await assert.rejects(weatherCoast(device,{...rock,belts:cycle},settings),/rim/);
 });
});

test('long storms yield between crest blocks and stop when both endpoints of a torn span are spent',async()=>{
 await withKaminosGpu(async({device})=>{
  // One isolated face. The material spacing is small compared with a
  // station so there is no tear around either of the two dry corners.
  const shoreRims=new Float32Array(4*16);
  const shoreWalls=new Float32Array([1,0,1,5, 0,1,1,5, -1,0,1,5, 0,-1,1,5]);
  const belts=[[2.42,0,-2.42],[2.42,0,2.42],[-2.42,0,2.42],[-2.42,0,-2.42]].map((outer,w)=>{
   shoreRims[16*w+3]=-1;shoreRims[16*w+7]=w;
   return {id:0,center:[0,0,0],outer,depth:.32,tint:[1,1,1],next:(w+1)%4,prev:(w+3)%4};
  });
  const source={columns:new Uint32Array([0,0,0,4]),collars:[0],belts,shoreRims,shoreWalls};
  // Count real submissions, forwarding all calls to the native device.
  let calls=0;
  const queue={writeBuffer:device.queue.writeBuffer.bind(device.queue),submit(buffers){calls++;device.queue.submit(buffers);}};
  const gpu=new Proxy(device,{get(d,key){
   if(key==='queue')return queue;
   const value=d[key];return typeof value==='function'?value.bind(d):value;
  }});
  const run=storm=>undercutCoast(gpu,source,{storm,bearing:0,spacing:1});
  const spent=await run(512);
  const face=band(spent,0,0);
  assert.ok(face.every(p=>p.broken>0&&p.flux>0)&&!band(spent,0,3).at(-1).broken);
  assert.ok(face[0].recession===0&&face.slice(1).every(p=>p.recession>=.1));
  assert.ok(calls>1,'an arbitrarily long storm cannot occupy one submission');
  const settledCalls=calls;
  calls=0;
  const again=await run(1024);
  assert.equal(calls,settledCalls,'the dry end of a released span keeps requesting waves');
  assert.deepEqual(again.positions,spent.positions);
  // With grazing incidence the same endpoints still have room to
  // recede after the first dispatch. Preserve the fractional last crest.
  shoreWalls[0]=.12;
  const mid=await run(128),last=await run(129),partial=await run(128.75);
  const depth=s=>band(s,0,0)[1].recession;
  assert.ok(depth(mid)<depth(partial)&&depth(partial)<depth(last));
 });
});
