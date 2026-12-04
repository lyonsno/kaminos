// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {surfaceRouting} from '../experiments/hill-terrain/region-water.mjs';
const sum=a=>a.reduce((s,v)=>s+v,0);
function bowl(sill=.5){
 const n=9,heights=Float64Array.from({length:n*n},(_,i)=>{
  const x=i%n,z=Math.floor(i/n),r=Math.max(Math.abs(x-4),Math.abs(z-4));
  if(r<2)return 0;
  if(x===4&&z===6)return sill;
  return r===2?.5:-.25+.005*(8-z);
 });
 return {n,dx:1,dz:1,heights,outlets:[76]};
}
test('a closed hollow stores the first storm, spills excess and releases old water at a breach',()=>{
 const g=bowl(),water=new Float64Array(81);water[40]=1;
 const routing=surfaceRouting(g),first=routing.route(water);
 assert.ok(Math.abs(sum(first.pond)-1)<1e-8,'first cubic metre stays upstream');
 assert.ok(first.exported<1e-8);
 const next=first.pond.slice();next[40]+=4;
 const full=routing.route(next);
 assert.ok(Math.abs(full.exported-.5)<1e-8);
 const breached=surfaceRouting(bowl(.1)).route(full.pond);
 assert.ok(Math.abs(breached.exported-3.6)<1e-8);
});
test('the same three cubic metres of solid block a channel across its width but leave it open along its length',()=>{
 const n=13,dx=1,dz=1,outlets=Array.from({length:n},(_,i)=>n*(n-1)+i);
 for(const across of [true,false]){
  const heights=Float64Array.from({length:n*n},(_,i)=>{
   const x=i%n,z=Math.floor(i/n);
   const stone=across?z===8&&x>=5&&x<=7:x===6&&z>=7&&z<=9;
   return (12-z)*.05+(x>=5&&x<=7?0:2)+Number(stone);
  });
  const water=new Float64Array(n*n);water[n+5]=25;
  const a=surfaceRouting({n,dx,dz,outlets,heights}).route(water);
  assert.ok(Math.abs(sum(a.pond)-(across?18.6:0))<1e-8);
  assert.ok(Math.abs(a.exported+sum(a.pond)-25)<1e-8);
 }
});
test('a small storm fills its own nested hollow before spilling across the internal saddle',()=>{
 const n=9,heights=new Float64Array(n*n).fill(2),left=4*n+2,right=4*n+5;
 heights[left]=heights[right]=0;heights[left+1]=heights[left+2]=.5;
 const water=new Float64Array(n*n);water[left]=.3;
 const route=surfaceRouting({n,dx:1,dz:1,heights,outlets:[8*n+4]});
 assert.equal(route.route(water).pond[right],0);
 water[left]=.7;const f=route.route(water);assert.ok(Math.abs(f.pond[right]-.2)<1e-8);
});
test('four regional histories conserve both storms and use the actual landings at the next rain',async()=>{
 const {regionHistory}=await import('../experiments/hill-terrain/region.mjs');
 const finals=[];
 for(const geology of ['ledge','friable']){
  let inherited;
  for(const climate of ['burst','steady']){
   const h=regionHistory({geology,climate}),f=h.frames.at(-1);
   assert.deepEqual(h.frames.map(f=>f.hours),[0,12,48,48,60,96]);
   for(const s of h.frames){
    assert.ok(Math.abs(s.budget.residual)<1e-7);
    assert.ok(s.soil.every((v,i)=>v>=0&&v<=s.capacity[i]+1e-10));
    if(s.sediment)assert.ok(Math.abs(s.sediment.eroded-s.sediment.deposited-s.sediment.exported)<1e-8);
   }
   if(inherited)assert.deepEqual(h.frames[0].heights,inherited);else inherited=h.frames[0].heights;
   assert.ok(Math.abs(f.budget.rain-98.304)<1e-7);assert.ok(h.fall.seconds>0);
   assert.ok(h.released.some((yes,i)=>yes&&(!h.fall.final[i]||Math.hypot(...h.fall.final[i].slice(0,3).map((v,k)=>v-h.frames[0].poses[i][k]))>.1)));
   finals.push(f.budget.soilM3);
   if(geology==='ledge'&&climate==='burst'){
    const control=regionHistory({geology,climate,pile:'removed'});
    assert.deepEqual(control.frames[2],h.frames[2]);assert.deepEqual(control.fall.final,h.fall.final);
    assert.ok(f.pond.some((v,i)=>Math.abs(v-control.frames[5].pond[i])>.01),'actual pile alters the receiving water');
   }
  }
 }
 assert.ok(finals[1]>finals[0]&&finals[3]>finals[2]);
 const other=regionHistory({seed:88,geology:'friable'});
 assert.ok(other.frames.at(-1).budget.rain>0&&Math.abs(other.frames.at(-1).budget.residual)<1e-7);
 assert.throws(()=>regionHistory({geology:'meadow'}),/recipe/);
});
test('loose soil slumps off an unsupported face while exposed rock may stand steep',async()=>{
 const {regionHistory}=await import('../experiments/hill-terrain/region.mjs');
 const h=regionHistory({geology:'friable',climate:'steady'}),{n,dx}=h.grid;
 for(const f of h.frames)for(let z=0;z<n;z++)for(let x=0;x<n;x++){
  const i=z*n+x;
  for(const j of [x+1<n?i+1:i,z+1<n?i+n:i]){
   const [high,low]=f.heights[i]>=f.heights[j]?[i,j]:[j,i];
   if(f.cover[high]>.001)assert.ok(f.heights[high]-f.heights[low]<=.9*dx+.002,
    'unsupported soil at '+x+','+z+' in stage '+f.stage);
  }
 }
});
test('released source rock clears the terrain triangles beneath its whole basal face',async()=>{
 const {regionHistory}=await import('../experiments/hill-terrain/region.mjs');
 const {terrainHeight}=await import('../experiments/hill-terrain/watershed-ground.mjs');
 const h=regionHistory({geology:'ledge',climate:'burst'});
 for(const frame of [h.frames[0],h.frames[2]])for(const [i,b] of h.blocks.entries()){
  if(!h.released[i])continue;
  const pose=frame.poses[i],v=b.vertices,g={...h.grid,heights:frame.heights};
  for(let o=0;o<v.length;o+=9){
   for(let a=0;a<=12;a++)for(let c=0;c<=12-a;c++){
    const p=[0,1,2].map(k=>pose[k]+(a*v[o+k]+c*v[o+3+k]+(12-a-c)*v[o+6+k])/12);
    assert.ok(terrainHeight(g,p[0],p[2])<=p[1]+.00001,'terrain intersects '+b.id+' during '+frame.stage);
   }
  }
 }
});
