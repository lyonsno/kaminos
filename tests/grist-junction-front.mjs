// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {basaltSeed,basaltAreaTargets} from '../earth-gpu/basalt-seed.mjs';
import {bakeJunctionFront} from '../earth-gpu/junction-front.mjs';

const diff=(a,b,p)=>a.map((x,i)=>x-b[i]-p*Math.round((x-b[i])/p));
export function inspect(section,seed){
 const {vertices,edges}=section, {period,cells}=seed, areas=cells.map(()=>0);
 const arms=vertices.map(()=>[]), pairs=new Set(),faces=cells.map(()=>new Map()),lengths=[];
 for(const [a,b,l,r] of edges){
  assert.ok(l!==r&&a!==b);
  const pair=[l,r].sort((x,y)=>x-y).join('-');assert.ok(!pairs.has(pair));pairs.add(pair);
  const ab=diff(vertices[b],vertices[a],period);
  arms[a].push(ab);arms[b].push(ab.map(x=>-x));lengths.push(Math.hypot(...ab));
  for(const [c,i,j] of [[l,a,b],[r,b,a]]){
   assert.ok(!faces[c].has(i));faces[c].set(i,j);
   const p=diff(vertices[i],cells[c],period),q=diff(vertices[j],cells[c],period);
   areas[c]+=(p[0]*q[1]-p[1]*q[0])/2;
  }
 }
 for(const ring of faces){
  const first=ring.keys().next().value;let v=first,seen=new Set();
  while(!seen.has(v)){seen.add(v);assert.ok(ring.has(v));v=ring.get(v);}
  assert.ok(v===first&&seen.size===ring.size&&seen.size>=3);
 }
 assert.ok(areas.every(a=>a>0));assert.ok(Math.abs(areas.reduce((a,b)=>a+b)-period**2)<1e-4);
 const angles=[];
 for(const d of arms){assert.equal(d.length,3);for(let j=0;j<3;j++){
  const a=d[j], b=d[(j+1)%3];angles.push(Math.acos(Math.max(-1,Math.min(1,(a[0]*b[0]+a[1]*b[1])/(Math.hypot(...a)*Math.hypot(...b)))))*180/Math.PI);
 }}
 const mean=v=>v.reduce((a,b)=>a+b)/v.length;
 const sd=v=>Math.sqrt(mean(v.map(x=>(x-mean(v))**2)));
 return {angleSD:sd(angles),sideCV:sd(lengths)/mean(lengths),areaCV:sd(areas)/mean(areas),pairs};
}
test('the periodic front matures across shared rock boundaries and trades a contact',async()=>{
 await withKaminosGpu(async({device})=>{
  const history=await bakeJunctionFront(device,basaltSeed,{steps:160,sidePreference:.65});
  const start=inspect(history[0],basaltSeed),end=inspect(history.at(-1),basaltSeed);
  assert.ok(end.angleSD<start.angleSD*.8,'junction angles must mature');
  assert.ok(end.sideCV<start.sideCV,'within-tile edge variation decreases');
  assert.ok(end.areaCV>start.areaCV*.65,'preserve meaningful differences in column size');
  const loaded=await bakeJunctionFront(device,basaltSeed,{steps:260,sidePreference:.45,targetAreas:basaltAreaTargets(basaltSeed,.55)});
  const deep=inspect(loaded.at(-1),basaltSeed);
  assert.ok([...start.pairs].some(p=>!deep.pairs.has(p)),'loading should close an old wall');
  for(const section of loaded)inspect(section,basaltSeed);
  assert.equal(history.length,161);
  for(const section of history)inspect(section,basaltSeed);
  const general=await bakeJunctionFront(device,basaltSeed,{steps:160,sidePreference:0});
  assert.ok(end.sideCV<inspect(general.at(-1),basaltSeed).sideCV,'material rule influences side lengths');
 });
});
