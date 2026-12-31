// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {basaltSeed,basaltAreaTargets} from '../earth-gpu/basalt-seed.mjs';
import {bakeJunctionFront} from '../earth-gpu/junction-front.mjs';
import {frontSurface} from '../earth-gpu/junction-section.mjs';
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
  const held={...source,shoreRims:source.shoreRims.slice()};
  for(let j=source.columns[34];j<source.columns[34]+source.columns[35];j++){
   if(held.shoreRims[j*16+3]===4)held.shoreRims[j*16+3]=-1;
  }
  const control=await run(when+1,held);
  assert.deepEqual(stone(control,4),stone(after,4));
  assert.deepEqual(stone(control,8),stone(source,8));
  assert.deepEqual((await run(when)).positions,broken.positions);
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
   assert.equal(setup.undercut,true);
   await scene.operations.configure({storm:12.5});
   assert.ok(position().length<inAir.length);
   await scene.operations.configure({storm:0});
   await scene.operations.configure({storm:setup.storm});
   assert.deepEqual(position(),inAir);
   await scene.operations.configure({undercut:false});
   assert.deepEqual(position(),old);
  }finally{await scene.dispose();}
 });
});
