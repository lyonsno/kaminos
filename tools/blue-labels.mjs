// Generate one linear-light dataset for the Paint networks. Run in Greenroom.
// node tools/blue-labels.mjs <new-output-directory> [--directional]
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {withKaminosGpu} from './shader-herder.mjs';
import {SurfaceTeacher} from '../src/surface-teacher.mjs';
import {sprayTrainingQuery} from './spray-training.mjs';
import {deposit,cure,width,length} from '../experiments/coating-peel/spray-cure.mjs';
import {bluePanel,sheetField,sheetChannels,atAddress,patchField,directionalInputs,stations,spacing} from '../experiments/coating-peel/blue-panel.mjs';
import {referenceSource} from '../experiments/coating-peel/spray-reference.mjs';
import {rays as lipRays,profile,radius,sources} from '../experiments/coating-peel/strip-return.mjs';
import {stripLights,makeCoupon} from '../experiments/coating-peel/spray-display.mjs';
import {Color} from '../lib/three.core.js';
import {materials} from '../experiments/coating-peel/spray-display.mjs';
export const palettes={teal:[0x71868c,0xb9633f,0x166f6a],blue:[0xbcc5c9,0xd7ad71,0x173a81]};
export function finish(key){ materials.forEach((m,i)=>m.color=new Color(palettes[key][i]).toArray()); }
export const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
export const norm=a=>a.map(x=>x/Math.hypot(...a));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const sub=(a,b)=>a.map((n,i)=>n-b[i]);
export function contact(tri,bary,v){
 let g=norm(cross(sub(tri.b,tri.a),sub(tri.c,tri.a)));
 if(dot(g,v)<0)g=g.map(x=>-x);
 let n=norm([0,1,2].map(k=>tri.finish.reduce((s,c,i)=>s+bary[i]*c.normal[k],0)));
 if(dot(n,g)<0)n=n.map(x=>-x);
 if(dot(n,v)<=0)n=g;
 const layer=tri.materialIndex,m=materials[layer],t=tri.coating?Math.exp(-Math.max(0,dot(tri.coating.opticalDepth,bary))):0;
 const c=m.color.map((x,i)=>x+(materials[1].color[i]-x)*t);
 return {n,g,c,t,layer,v,rough:m.roughness,metal:m.metalness};
}
export function direct(q,lights){
 const {n,g,c,rough:r,metal:m,v}=q, a2=Math.max(.02,r*r)**2;
 const nv=dot(n,v),rgb=[0,0,0];
 const G=x=>2*x/Math.max(x+Math.sqrt(a2+(1-a2)*x*x),1e-8);
 for(const light of lights){
  const l=norm(light.position),nl=dot(n,l); if(nv<=0||nl<=0||dot(g,l)<=0)continue;
  const h=norm(l.map((x,j)=>x+v[j])),nh=Math.max(0,dot(n,h)),vh=Math.max(0,dot(v,h));
  const D=a2/(Math.PI*(nh*nh*(a2-1)+1)**2),s=D*G(nl)*G(nv)/Math.max(4*nl*nv,1e-8);
  for(let j=0;j<3;j++){const f0=.04+(c[j]-.04)*m,f=f0+(1-f0)*(1-vh)**5;
   rgb[j]+=(c[j]*(1-m)*(1-f)/Math.PI+f*s)*nl*light.color[j];}
 }
 return rgb;
}
export function basis(q,lights){
 const x=[1,Math.max(0,dot(q.n,q.v)),0,0,0,0,0];
 for(const l of lights){const nl=Math.max(0,dot(q.n,l.position))/lights.length,h=norm(l.position.map((p,j)=>p+q.v[j])),p=Math.min(1,Math.max(0,dot(q.n,h)));
  x[2]+=nl;for(const [i,k] of [8,32,128,512].entries())x[i+3]+=nl*p**k;}
 return x;
}

if(process.argv[1]&&fs.existsSync(process.argv[1])&&import.meta.url===pathToFileURL(fs.realpathSync(process.argv[1])).href)await generate(process.argv[2],process.argv[3]);
async function generate(out,flag){
assert.ok(!flag||flag==='--directional');
const directional=flag==='--directional';
fs.mkdirSync(out);
const write=(file,data)=>fs.writeFileSync(path.join(out,file),JSON.stringify(data));
const fit=JSON.parse(fs.readFileSync(new URL('../experiments/coating-peel/held-spray-fit.json',import.meta.url)));
finish('blue');
assert.equal(fit.seed,34);
const slashes=[{points:[[.14,1.4],[6.27,1.83]],depth:30},{points:[[.24,4.3],[6.12,3.15]],depth:52}];
const crossCut=[{points:[[3,.15],[4.4,5]],depth:64},{points:[[1,3.7],[5.9,2.6]],depth:38}];
// Cross each shape with all three training cuts. Keep both original
// unloads and their entire looping score unseen during optimization.
const conditions=[[0,0],[.68,.68],[.78,.78],[.92,.92],[.78,1],[.55,.87]];
const cases=conditions.flatMap(([load,peak])=>[[],slashes,crossCut].map(strokes=>[load,peak,strokes]));
cases.push([.78,.89,fit.strokes,true],[.78,.95,fit.strokes,true]);
// Add the intervening histories after the two measurements. Their new
// proposals must not perturb the original general rays or teacher seeds.
const transition=directional?[
 [18,29],[18,35],[18,39],[18,41],[18,43],[18,44],[18,46],[18,47],[18,49],[18,51],[18,55],[18,60],
 [13,40],[13,47],[23,43],[23,50]
]:[];
const registeredRays=lipRays().map(({origin,direction})=>({origin,direction}));
if(directional)for(const peak of [.86,.92,.98])for(const strokes of [[],slashes,crossCut])cases.push([.78,peak,strokes]);
const cuts=new Map([[slashes,'slashes'],[crossCut,'cross'],[fit.strokes,'loop']]);
// Change the distant reflectors without giving the net the held drawing.
// Open, shallow passes along and across the lip vary pitch and curvature.
if(directional){
 const track=(depth,f)=>({depth,points:Array.from({length:61},(_,j)=>f(j/60))});
 const scuffs=[
  [track(26,t=>[.3+5.8*t,2.6+.8*Math.sin(8*t)])],
  [track(30,t=>[3.8+1.3*Math.cos(6*t),.2+4.8*t]),track(22,t=>[.5+5.7*t,4.3-1.6*t*t])],
  [track(32,t=>[2.1+3.7*t,1.2+3*t+.65*Math.cos(12*t)]),track(28,t=>[4.8+.55*Math.sin(7*t),4.9-4.5*t])],
  [1.4,2.1,3.3].map((z,i)=>track(24+6*i,t=>[.4+5.6*t,z+1.2*t+.4*Math.sin(11*t+i)]))
 ];
 // Cut the receiving side too. The same eye rays previously struck flat
 // enamel on every scuff. Vary the wall position, rake and groove depth
 // independently of the distant scuff. No paths from the loop are reused.
 const grooves=[
  track(28,t=>[1.86,.2+2*t]),
  track(30,t=>[2.02-.19*t,.25+2*t]),
  track(32,t=>[1.89+.04*Math.sin(6*t),.1+2.2*t]),
  track(30,t=>[1.84+.15*t,.35+1.7*t])
 ];
 for(const [k,strokes] of scuffs.entries()){
  strokes.push(grooves[k]);
  cuts.set(strokes,'scuff-'+k);
  for(const peak of [.78,.86,.92,.98,1])cases.push([.78,peak,strokes]);
 }
}
const counts=[],samples=24;
let seed=12312026,frame=0;
const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/2**32;};
const log=x=>Math.asinh(x/.035);
const fd=fs.openSync(path.join(out,'samples.jsonl'),'wx');
const wet=deposit(34);
await withKaminosGpu(async({device})=>{
 for(const [index,[load,peak,strokes,held=false]] of cases.entries()){
  const panel=bluePanel(cure(wet,'long'),{strokes,load,peak}),history=panel.history();
  const source=referenceSource(panel.sheet,{long:true},materials,history);
  const teacher=new SurfaceTeacher(device,{...source,environment:.15,bounces:4,lights:stripLights(18,42)});
  const coupon=makeCoupon(panel.sheet,{lights:null},history);
  const field=sheetField(coupon.top.geometry);
  const patches=directional?patchField(coupon.top.geometry,field):null;
  coupon.root.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  const count={load,peak,cut:cuts.get(strokes)??'uncut',held,bands:[],rows:0,proposals:{},layers:[0,0,0]};counts.push(count);
  if(directional)count.transitionRows=0;
  if(count.cut.startsWith('scuff-'))count.strokes=strokes;
  try{
   const groups=[[],[],[],[]];
   for(const t of source.triangles){
    const [a,b,c]=t.rest;
    const area=(b[0]-a[0])*(c[2]-a[2])-(c[0]-a[0])*(b[2]-a[2]);
    const group=Math.abs(area)<1e-10||area>0?3:t.materialIndex;
    groups[group].push(t.a.map((v,i)=>(v+t.b[i]+t.c[i])/3));
   }
   const choose=g=>g[Math.floor(random()*g.length)];
   for(let i=0;i<(held?9:16+transition.length);i++){
    const focused=i>=16;
    const band=held&&i>=6;
    // Share one strip across a chart-stratified batch. One actual primary
    // hit proposes its light via the 95/5 half-difference/BSDF sampler.
    let view,angles,proposal;
    if(focused){
     angles=transition[i-16];proposal='training across the strip';
    }else if(band){
     angles=[18,42+3*(i-6)];proposal='registered held line';
    }else if(held||i%4===0){
     view=held?norm([-1.85,1.35,-1.43]):norm([-2+random(),.65+random(),-1.9+random()]);
     angles=held?[18,27+i*5]:[5+random()*36,22+random()*38];proposal='near fold';
    }else{
     const query=await sprayTrainingQuery(teacher,choose(groups[2]),random);
     if(!query){count.missedGuide=(count.missedGuide??0)+1;continue;}
     ({view,angles,source:proposal}=query.shot);
    }
    count.proposals[proposal]=(count.proposals[proposal]??0)+1;
    const lights=stripLights(...angles);teacher.setLights(lights);
    let rays;
    if(focused){
     // Stagger the rows and columns along and to either side of the line.
     // Only the training cuts receive these views. No profile reaches inference.
     rays=registeredRays.filter((_,j)=>Math.floor(j/profile.length)%2===(i+index)%2 &&
       (j%profile.length+Math.floor(j/profile.length)*3+i+index)%10===0);
    }else{
     const targets=groups.flatMap((g,k)=>g.length?Array.from({length:[24,24,144,16][k]},()=>choose(g)):[]);
     rays=band?registeredRays:targets.map(p=>({origin:p.map((x,j)=>x+view[j]*2),direction:view.map(x=>-x)}));
    }
    const hits=await teacher.firstHits(rays);
    const expanded=rays.flatMap(ray=>Array(samples).fill(ray));
    const sample=focused?10000+index*transition.length+i:frame++;
    const results=await teacher.evaluate(expanded,{sample});
    // Replay the identical path seeds for coverage accounting only. Keep
    // first-hit geometry, probe features and the full RGB target unchanged.
    const bounce=focused?sources(await teacher.secondLight(expanded,{sample})):null;
    const coverage={angles,rows:0,tilted:0,lit:0};
    assert.equal(results.length,rays.length*samples);
    const rows=[];
    for(const [j,h] of hits.entries()){
     if(band)assert.ok(h?.rest,"no visible material on held line");
     if(!h?.rest)continue;
     if(band||focused)view=rays[j].direction.map(x=>-x);
     const tri=source.triangles[h.triangleIndex],q=contact(tri,h.barycentric,view);
     const u=h.rest[0]/width,v=h.rest[2]/length,light=lights[3].position;
     const rgb=[0,0,0];
     for(let k=0;k<samples;k++){
      const r=results[j*samples+k];assert.equal(r[3],1);
      for(let c=0;c<3;c++)rgb[c]+=r[c]/samples;
     }
     if(bounce&&q.n[1]<.98){
      coverage.tilted++;
      // As in strip-return, the far half starts at 3.2 mm. Count a
      // contribution of at least .01 linear luminance per camera ray.
      let far=0;
      for(let k=j*samples;k<(j+1)*samples;k++)if(bounce.x[k]>=width/2)far+=bounce.energy[k];
      if(far/samples>=.01)coverage.lit++;
     }
     const directRGB=direct(q,lights);
     const x=[...q.n,...q.g,...view,...light,...[0,1,2].map(m=>+(m===q.layer)),q.t,2*u-1,2*v-1,
       ...basis(q,lights).slice(1),...directRGB.map(x=>log(x)/5),dot(view,light)];
     const bend=atAddress(field,u,v);
     assert.equal(bend.length,sheetChannels);assert.equal(x.length,28);assert.ok([...x,...bend,...rgb].every(Number.isFinite));
     const extra=directional?directionalInputs(patches,[u,v],q.n,view,light):[];
     assert.ok(extra.every(Number.isFinite));
     rows.push([index,...x,...bend,...extra,...rgb]);count.rows++;count.layers[q.layer]++;
    }
    if(focused){
     count.transitionRows+=rows.length;
     coverage.rows=rows.length;
     (count.returns??=[]).push(coverage);
    }
    if(band)count.bands.push({angles,start:count.rows-rows.length,length:profile.length,radius});
    fs.writeSync(fd,rows.map(row=>JSON.stringify(row)+'\n').join(''));
   }
   assert.ok(count.rows>0);
   write('panels.json',{trainingScope:directional?'directional-peels':'crossed-peels',
     ...(directional?{transition,stations,spacing}:{}),seed:34,loop:fit.loopSHA,samples,counts});console.log(count);
  }finally{teacher.dispose();}
 }
},{onEvidence:e=>write('device.json',e)});
fs.closeSync(fd);
}
