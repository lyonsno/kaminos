// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeFormation} from '../experiments/hill-terrain/formation.mjs';
import {volumeSpatialConfig} from '../experiments/hill-terrain/volume-spatial.mjs';
import {packVolumeBodies} from '../experiments/hill-terrain/volume-model.mjs';
import {terrainHeight} from '../experiments/hill-terrain/watershed-ground.mjs';
import {makeWatershed} from '../experiments/hill-terrain/watershed.mjs';

const bytes=readFileSync(new URL('../experiments/hill-terrain/cache/pastoral-hill-tors.hill',import.meta.url));
const formation=decodeFormation(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
const cases=[-12,12].map(dipDegrees=>makeWatershed(formation,{dipDegrees}));
test('reversing the same bed under identical starting ground changes exposures, eroded ground and fine deposits',()=>{
 const [west,east]=cases;
 assert.equal(east.account.dipDegrees,12,'recipe must actually drive the formed geology');
 assert.equal(west.account.dipDegrees,-12);
 assert.deepEqual(west.ground.initial,east.ground.initial);
 assert.deepEqual(west.account.forcing,east.account.forcing);
 assert.ok(east.ground.initial.every((y,i)=>Math.abs(y-4*(formation.state[4*i]+formation.state[4*i+1]))<1e-5));
 assert.ok(east.ground.exposed.some((x,i)=>x&&!west.ground.exposed[i]));
 assert.ok(west.ground.exposed.some((x,i)=>x&&!east.ground.exposed[i]));
 assert.ok(east.ground.bedrock.some((h,i)=>Math.abs(h-west.ground.bedrock[i])>.015));
 assert.ok(east.ground.fineDeposit.some((h,i)=>i/east.ground.n>east.ground.n*.74&&Math.abs(h-west.ground.fineDeposit[i])>.0001));
});
test('separate source budgets close and every local mobile slab debits its own delivered material',()=>{
 for(const {account,ground,model} of cases){
  assert.ok(account.sources.cap.coarse>0 && account.sources.weak.eroded>0);
  for(const s of Object.values(account.sources)){
   assert.ok(Math.abs(s.eroded-s.localBodies-s.coarseStored-s.fineStored-s.exported)<1e-5*Math.max(1,s.eroded));
  }
  const local=model.bodies.filter(b=>!b.anchored);
  assert.ok(local.length>0);
  assert.equal(new Set(local.map(b=>b.id)).size,local.length);
  let mass=0;
  for(const b of local){
   const lot=account.liveLots.find(l=>l.id===b.id);
   assert.ok(lot && lot.source==='cap' && lot.release!==lot.rest);
   assert.ok(Math.abs(b.mass-lot.mass)<1e-5);
   assert.ok(ground.exposed.length===ground.n**2);
   mass+=b.mass;
  }
  assert.ok(Math.abs(mass-account.sources.cap.localBodies)<1e-5);
  const integrated=ground.fineDeposit.reduce((a,h)=>a+h,0)*ground.dx*ground.dz*model.config.density;
  assert.ok(Math.abs(integrated-Object.values(account.sources).reduce((a,s)=>a+s.fineStored,0))<.01);
 }
});
test('every retained lot and fine deposit can be traced to its source across the comparison',()=>{
 for(const {ground:g,account:a,model} of cases){
  const cellArea=g.dx*g.dz,liveIDs=new Set(a.bodyIds);
  let live=0,all=0;
  for(const l of g.lots){
   assert.ok(l.sourceCells.some(([i])=>i===l.release));
   assert.ok(Math.abs(l.sourceCells.reduce((v,[,mass])=>v+mass,0)-l.mass)<1e-7);
   assert.equal(l.path[0],l.release);assert.equal(l.path.at(-1),l.rest);
   all+=l.mass;if(liveIDs.has(l.id))live+=l.mass;
  }
  assert.ok(Math.abs(all-a.sources.cap.coarse)<1e-6);
  assert.ok(Math.abs(live-a.sources.cap.localBodies)<1e-6);
  const staticMass=g.coarseDepth.reduce((v,d)=>v+d,0)*cellArea*model.config.rockDensity;
  assert.ok(Math.abs(staticMass-a.sources.cap.coarseStored)<1e-6);
  for(const [unit,depths] of Object.entries(g.finesBySource)){
   const mass=depths.reduce((v,d)=>v+d,0)*cellArea*model.config.density;
   assert.ok(Math.abs(mass-a.sources[unit].fineStored)<1e-6);
  }
 }
});
test('a deposited rigid block carries the source footprint and dip of its connected release',()=>{
 for(const {account:a,ground:g,model} of cases){
  for(const b of model.bodies){
   const lot=a.liveLots.find(l=>l.id===b.id);
   const slope=Math.tan(a.dipDegrees*Math.PI/180);
   assert.ok(b.solid.faces.some(f=>f.normal[1]>.85&&Math.abs(f.normal[0]/f.normal[1]-slope)<1e-7),'top face must follow source dip');
   const xs=lot.sourceCells.map(([i])=>g.x0+(i%g.n)*g.dx);
   const span=Math.max(...xs)-Math.min(...xs)+g.dx;
   const verts=b.solid.faces.flatMap(f=>f.vertices.map(v=>v[0]));
   assert.ok(Math.abs(Math.max(...verts)-Math.min(...verts)-span)<1e-6);
   const remaining=new Set(lot.sourceCells.map(([i])=>i)),stack=[lot.release];
   remaining.delete(lot.release);
   while(stack.length){const i=stack.pop();for(const j of [i-1,i+1,i-g.n,i+g.n])if(remaining.delete(j))stack.push(j);}
   assert.equal(remaining.size,0);
  }
 }
});
test('later fines cannot elevate a released slab or give its first reach free gravitational head',()=>{
 let inverted=0,moving=0;
 for(const {ground:g,model} of cases){
  for(const l of g.lots){
   const x=i=>i%g.n*g.dx,z=i=>Math.floor(i/g.n)*g.dz;
   const h=i=>g.bedrock[i]+g.cover[i];
   const highestInitialSurface=Math.max(...l.sourceCells.map(([i])=>g.initial[i]));
   if(h(l.toe)>highestInitialSurface)assert.equal(l.path.length,1,'new sediment filled above the entire original source');
   if(h(l.toe)>l.releaseBase) {inverted++;assert.equal(l.path.length,1,'an infilled toe above the source cannot receive this parcel');}
   let available=l.releaseBase;
   for(let k=1;k<l.path.length;k++){
    const i=l.path[k-1],j=l.path[k];available-=.63*Math.hypot(x(j)-x(i),z(j)-z(i));
    assert.ok(available>=h(j)-1e-6,'every reach spends head, including the first');moving++;
   }
   if(l.buried){assert.equal(l.release,l.rest);assert.ok(!l.live);}
   if(l.live){
    const body=model.bodies.find(b=>b.id===l.id);
    assert.ok(body.position[1]<=l.releaseCenterY+1e-5,'handed-off body must fit its release energy');
   }
  }
 }
 assert.ok(inverted>0 && moving>0);
});

test('at release every shed remnant enters hillside-wide pile contact once at its source',()=>{
 for(const dipDegrees of [12,-12]){
  const {account,model,ground:g}=makeWatershed(formation,{dipDegrees,stage:'rockfall'});
  assert.ok(model.bodies.length>=100,'the live hillside should use the pile solver population');
  assert.equal(model.bodies.length,account.releaseCount);
  assert.equal(account.stage,'rockfall');
  assert.equal(model.config.collision,'convex');
  const bins=volumeSpatialConfig(model,packVolumeBodies(model.bodies));
  for(const [axis,spacing] of [[0,g.dx],[2,g.dz]])assert.ok(bins.dimensions[axis]*bins.width>=(g.n-1)*spacing);
  const ids=new Set(model.bodies.map(b=>b.id));
  assert.equal(ids.size,account.releaseCount);
  const rockMass=model.bodies.reduce((s,b)=>s+b.mass,0);
  assert.ok(Math.abs(rockMass-account.sources.cap.coarse)<1e-6);
  assert.equal(account.sources.cap.coarseStored,0);
  for(const [i,b] of model.bodies.entries()){
   const l=account.liveLots[i];assert.equal(b.id,l.id);
   assert.equal(l.travel,0);assert.deepEqual(l.path,[l.release]);assert.equal(b.anchored,false);
   assert.ok(b.solid.faces.length>=4);
   const xs=l.sourceCells.map(([i])=>g.x0+i%g.n*g.dx),zs=l.sourceCells.map(([i])=>g.z0+Math.floor(i/g.n)*g.dz);
   const points=b.solid.faces.flatMap(f=>f.vertices);
   for(const [axis,coords,delta] of [[0,xs,g.dx],[2,zs,g.dz]]){
    assert.ok(Math.abs(Math.min(...points.map(p=>p[axis]+b.position[axis]))-(Math.min(...coords)-delta/2))<1e-5);
   }
  }
  for(const a of Object.values(account.sources))assert.ok(Math.abs(a.eroded-a.localBodies-a.fineInTransit)<1e-5);
  assert.ok(model.particles.length>0);
 }
});

test('a fresh release clears its occupied geological surface without lifting the rock',()=>{
 for(const dipDegrees of [12,-12]){
  const {model,ground:g,account}=makeWatershed(formation,{dipDegrees,stage:'rockfall'});
  const surface={...g,heights:g.bedrock.map((h,i)=>h+g.cover[i])};
  for(const b of model.bodies){
   const base=b.solid.faces.find(f=>f.normal[1]<-.9),v=base.vertices;
   const centre=[0,1,2].map(k=>v.reduce((s,p)=>s+p[k],0)/v.length);
   for(let i=0;i<v.length;i++)for(const t of [0,.25,.5,.75,1])for(const u of [0,.5,1]){
    const p=centre.map((c,k)=>b.position[k]+c*(1-u)+u*(v[i][k]*(1-t)+v[(i+1)%v.length][k]*t));
    assert.ok(terrainHeight(surface,p[0],p[2])<=p[1]+1e-5,'release intersects its terrain support');
   }
  }
  assert.ok(account.releaseScar.cutMass>0);
  assert.ok(Math.abs(account.releaseScar.cutMass-Object.values(account.releaseScar.bySource).reduce((a,b)=>a+b,0))<1e-6);
 }
});
