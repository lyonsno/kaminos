// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';
import {createOpticalParticles,opticalParticleSettings} from '../volume-optical-particles.mjs';
import {bakeParticleDetailMips} from '../volume-particle-detail.mjs';

function perspectiveLookAt(eye,target=[0,0,0],up=[0,1,0],fovY=Math.PI/3,aspect=1,near=.2,far=20){
 const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
 const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
 const norm=v=>{const l=Math.hypot(...v);return [v[0]/l,v[1]/l,v[2]/l];};
 const z=norm(sub(eye,target)),x=norm(cross(up,z)),y=cross(z,x);
 const view=[
  x[0],y[0],z[0],0,
  x[1],y[1],z[1],0,
  x[2],y[2],z[2],0,
  -dot(x,eye),-dot(y,eye),-dot(z,eye),1,
 ];
 const f=1/Math.tan(fovY/2),nf=1/(near-far);
 const proj=[
  f/aspect,0,0,0,
  0,f,0,0,
  0,0,(far+near)*nf,-1,
  0,0,2*far*near*nf,0,
 ];
 const vp=new Array(16).fill(0);
 for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)vp[c*4+r]+=proj[k*4+r]*view[c*4+k];
 return {vp,inverse:invert4x4(vp)};
}

function invert4x4(m){
 const a=m.slice(),inv=new Array(16).fill(0);
 for(let i=0;i<4;i++)inv[i*4+i]=1;
 // Column-major Gaussian elimination
 const get=(M,r,c)=>M[c*4+r],set=(M,r,c,v)=>{M[c*4+r]=v;};
 for(let col=0;col<4;col++){
  let pivot=col,best=Math.abs(get(a,col,col));
  for(let r=col+1;r<4;r++){const v=Math.abs(get(a,r,col));if(v>best){best=v;pivot=r;}}
  if(pivot!==col)for(let c=0;c<4;c++){
   const t=get(a,col,c);set(a,col,c,get(a,pivot,c));set(a,pivot,c,t);
   const u=get(inv,col,c);set(inv,col,c,get(inv,pivot,c));set(inv,pivot,c,u);
  }
  const diag=get(a,col,col);
  for(let c=0;c<4;c++){set(a,col,c,get(a,col,c)/diag);set(inv,col,c,get(inv,col,c)/diag);}
  for(let r=0;r<4;r++)if(r!==col){
   const factor=get(a,r,col);
   for(let c=0;c<4;c++){set(a,r,c,get(a,r,c)-factor*get(a,col,c));set(inv,r,c,get(inv,r,c)-factor*get(inv,col,c));}
  }
 }
 return inv;
}

function actualGrid(d,{state=[1,1,.2,3],velocity=[0,0,0]}={}){
 const fine=d.createBuffer({size:8*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const reactants=d.createTexture({size:[2,2,2],dimension:'3d',format:'rg32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 const material=new Float32Array(8*16),oxygen=new Float32Array(8*2);
 for(let i=0;i<8;i++){
  material.set([...velocity,0],i*16);
  material.set([state[2],state[1],state[0],0],i*16+4);
  oxygen.set([state[3],.01],i*2);
 }
 d.queue.writeBuffer(fine,0,material);
 d.queue.writeTexture({texture:reactants},oxygen,{bytesPerRow:16,rowsPerImage:2},[2,2,2]);
 return {fine,reactants,dispose(){fine.destroy();reactants.destroy();}};
}

async function detailFixture(d,run,{width=32,height=32,capacity=16,state=[1,1,.2,3],eye=[0,0,2.5],transparent=false}={}){
 const owner=createOpticalParticles(d,{transparent,indexedQuads:true,fusedResolve:true});
 const births=d.createBuffer({size:capacity*64+128,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const sourceUniform=d.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const grid=actualGrid(d,{state}),{fine,reactants}=grid;
 const cam=perspectiveLookAt(eye);
 const sf=new Float32Array(60);sf.set(cam.vp);sf.set([0,2,1,0],28);d.queue.writeBuffer(sourceUniform,0,sf);
 const target=d.createTexture({size:[width,height],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
 const depth=d.createTexture({size:[width,height],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
 const camera=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,1,1,0,0,0,1,0]);
 const bytesPerRow=Math.ceil(width*4/256)*256;
 const source={buffer:births,uniform:sourceUniform,width,height,pixels:capacity,samples:capacity,step:0,backtrace:0,reactionStepScale:1,viewProj:cam.vp};
 let currentInverse=cam.inverse;
 const setCamera=(nextEye,targetPoint=[0,0,0])=>{
  const next=perspectiveLookAt(nextEye,targetPoint);
  source.viewProj=next.vp;currentInverse=next.inverse;
 };
 const seed=rows=>{
  const padded=new Float32Array(capacity*16);padded.set(rows);
  d.queue.writeBuffer(births,0,padded);owner.reset();
 };
 const draw=async(step=0,settings={},extra={})=>{
  source.step=step;
  const e=d.createCommandEncoder();
  const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});dp.end();
  owner.encode(e,{
   view:target.createView(),format:'rgba8unorm',source,fine,reactants,dims:[2,2,2],
   invViewProj:currentInverse,depthZeroToOne:false,
   settings:{enabled:true,acquisitionMode:1,capacity,acquisitionSamples:capacity,refresh:0,exchangeStrength:0,stateLife:0,stretch:1,radius:.5,gain:.4,opacity:1,scatteredGain:0,...settings},
   cameraValues:camera,depth,identity:'detail-fixture',material:{sharedIncidentEnabled:false},...extra,
  });
  const read=d.createBuffer({size:bytesPerRow*height,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  e.copyTextureToBuffer({texture:target},{buffer:read,bytesPerRow},[width,height]);
  d.queue.submit([e.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const raw=new Uint8Array(read.getMappedRange());
  const out=new Uint8Array(width*height*4);
  for(let y=0;y<height;y++)out.set(raw.subarray(y*bytesPerRow,y*bytesPerRow+width*4),y*width*4);
  read.unmap();read.destroy();
  return out;
 };
 try{await run({owner,seed,draw,setCamera,width,height});}
 finally{owner.dispose();births.destroy();sourceUniform.destroy();grid.dispose();target.destroy();depth.destroy();}
}

function makeBirthRow({pos=[0,0,0],emission=[1.2,.45,.12],pitch=1,interval=1,scattered=[0,0,0]}={}){
 return [
  emission[0]+scattered[0],emission[1]+scattered[1],emission[2]+scattered[2],1,
  pos[0],pos[1],pos[2],1,
  0,interval,0,pitch,
  emission[0],emission[1],emission[2],0,
 ];
}

function lumaAt(pixels,width,x,y){
 const i=(y*width+x)*4;
 return .2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];
}

function ringStats(pixels,width,height,rMin,rMax){
 const cx=(width-1)/2,cy=(height-1)/2,vals=[];
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const r=Math.hypot(x-cx,y-cy);
  if(r>=rMin&&r<=rMax){
   const i=(y*width+x)*4;
   vals.push({x,y,r,r8:pixels[i],g8:pixels[i+1],b8:pixels[i+2],l:lumaAt(pixels,width,x,y)});
  }
 }
 const mean=vals.reduce((s,v)=>s+v.l,0)/Math.max(1,vals.length);
 const variance=vals.reduce((s,v)=>s+(v.l-mean)**2,0)/Math.max(1,vals.length);
 return {vals,mean,std:Math.sqrt(variance)};
}

test('volumetric detail settings expose Play-2 defaults, validate ranges and never reset the pool',async()=>{
 const d=opticalParticleSettings();
 assert.equal(d.detailStrength,0);
 assert.equal(d.detailTaps,0);
 assert.equal(d.detailScale,1.5);
 assert.equal(d.detailCoreShift,.5);
 assert.equal(d.detailSmokeCarve,.7);
 assert.equal(d.detailBurialFade,0);
 assert.throws(()=>opticalParticleSettings({detailStrength:1.5}),/detailStrength/i);
 assert.throws(()=>opticalParticleSettings({detailStrength:-.1}),/detailStrength/i);
 assert.throws(()=>opticalParticleSettings({detailTaps:3}),/detailTaps/i);
 assert.throws(()=>opticalParticleSettings({detailTaps:.5}),/detailTaps/i);
 assert.throws(()=>opticalParticleSettings({detailScale:0}),/detailScale/i);
 assert.throws(()=>opticalParticleSettings({detailCoreShift:1.2}),/detailCoreShift/i);
 assert.throws(()=>opticalParticleSettings({detailSmokeCarve:1.2}),/detailSmokeCarve/i);
 assert.throws(()=>opticalParticleSettings({detailBurialFade:1.2}),/detailBurialFade/i);
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw})=>{
  seed(makeBirthRow());
  await draw(0,{detailStrength:0});
  assert.equal(owner.needsReset({width:32,height:32,step:0,settings:{enabled:true,acquisitionMode:1,capacity:16,detailStrength:1,detailTaps:2,detailScale:2.5,detailCoreShift:.8,detailSmokeCarve:.9,detailBurialFade:.5},identity:'detail-fixture'}),false,'toggling Play-2 detail settings preserves retained carriers');
 }));
});

test('detailStrength = 0 is byte-identical to baseline across depth modes with zero detail memory',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw})=>{
  const rows=new Float32Array(32);
  rows.set(makeBirthRow({pos:[0,0,.3],emission:[.8,.3,.1]}),0);
  rows.set(makeBirthRow({pos:[.05,-.04,-.3],emission:[1.6,.7,.2]}),16);
  seed(rows);
  for(const depthMode of [0,1,2]){
   const base=await withGpuErrorScopes(device,'baseline depthMode='+depthMode,()=>draw(0,{depthMode,depthSlices:8,depthScale:1}));
   const off=await withGpuErrorScopes(device,'detail off depthMode='+depthMode,()=>draw(0,{depthMode,depthSlices:8,depthScale:1,detailStrength:0,detailTaps:2,detailScale:3,detailCoreShift:1,detailSmokeCarve:1,detailBurialFade:1}));
   assert.deepEqual(off,base,'detailStrength = 0 must match baseline byte-for-byte in depthMode '+depthMode);
   assert.equal(owner.read().detail?.effective,'off');
   assert.equal(owner.read().detail?.bytes,0);
  }
 }));
});

test('detailStrength > 0 creates non-smooth internal structure, hot-core/cool-rim shift, preserves mean energy and skips tiny carriers',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw,width,height})=>{
  seed(makeBirthRow({pos:[0,0,0],emission:[1.0,.35,.08]}));
  const base=await withGpuErrorScopes(device,'smooth large carrier',()=>draw(0,{radius:.55,detailStrength:0}));
  const detailed=await withGpuErrorScopes(device,'detailed large carrier',()=>draw(0,{radius:.55,detailStrength:1,detailTaps:1,detailScale:1.8,detailCoreShift:.8,detailSmokeCarve:0}));
  assert.equal(owner.read().detail?.effective,'active');
  assert.ok(owner.read().detail?.bytes>1000000,'3D mipmapped detail volume memory is reported honestly');

  const baseRing=ringStats(base,width,height,8,16);
  const detRing=ringStats(detailed,width,height,8,16);
  assert.ok(detRing.std>baseRing.std+8,`expected substantial internal spatial contrast inside carrier (got detail std=${detRing.std.toFixed(2)} vs base std=${baseRing.std.toFixed(2)})`);

  // Verify filled hot-core / cool-rim chromatic shift: brightest modulated ring pixels must be hotter (higher G/R) than dimmest!
  const sorted=[...detRing.vals].filter(v=>v.r8>=15).sort((a,b)=>a.l-b.l);
  assert.ok(sorted.length>=24,'carrier ring has enough active pixels');
  const k=Math.max(6,Math.floor(sorted.length*.2));
  const coolGR=sorted.slice(0,k).reduce((s,v)=>s+v.g8/Math.max(1,v.r8),0)/k;
  const hotGR=sorted.slice(-k).reduce((s,v)=>s+v.g8/Math.max(1,v.r8),0)/k;
  assert.ok(hotGR>coolGR+.04,`brighter cores must shift hotter than dim rims (hot G/R=${hotGR.toFixed(3)}, cool G/R=${coolGR.toFixed(3)})`);

  // Mean energy conservation across 8 distinct 3D world positions spanning a full texture period
  let baseSum=0,detSum=0;
  for(let k=0;k<8;k++){
   const rows=new Float32Array(16*16);
   const ox=((k&1)-.5)*.32,oy=(((k>>1)&1)-.5)*.32,oz=(((k>>2)&1)-.5)*.35;
   rows.set(makeBirthRow({pos:[ox,oy,oz],emission:[.6,.3,.1]}),0);
   seed(rows);
   const b=await draw(0,{radius:.45,detailStrength:0,gain:.35});
   const d=await draw(0,{radius:.45,detailStrength:1,detailTaps:1,detailScale:1.5,detailCoreShift:.5,detailSmokeCarve:0,gain:.35});
   for(let i=0;i<b.length;i+=4){
    baseSum+=.2126*b[i]+.7152*b[i+1]+.0722*b[i+2];
    detSum+=.2126*d[i]+.7152*d[i+1]+.0722*d[i+2];
   }
  }
  const relErr=Math.abs(detSum-baseSum)/Math.max(1,baseSum);
  assert.ok(relErr<.12,`mean-preserving 3D detail should conserve integrated luminance across world positions (relErr=${(relErr*100).toFixed(2)}%)`);

  // Tiny carrier (< 3 px screen radius) skips texture taps and matches smooth Gaussian
  seed(makeBirthRow({pos:[0,0,0],emission:[1.2,.45,.12]}));
  const tinyBase=await draw(0,{radius:.03,detailStrength:0});
  const tinyDet=await draw(0,{radius:.03,detailStrength:1,detailTaps:0,detailScale:1.5,detailCoreShift:.8});
  let maxDiff=0;
  for(let i=0;i<tinyBase.length;i++)maxDiff=Math.max(maxDiff,Math.abs(tinyDet[i]-tinyBase[i]));
  assert.ok(maxDiff<=2,`tiny sub-threshold carrier should skip detail taps (maxDiff=${maxDiff})`);
 },{width:64,height:64,state:[0,0,0,3]}));
});

test('Pass 2 extinction carving mirrors Pass 4 so carved soot openings transmit behind-flame light',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,width,height})=>{
  // Slot 0: pure-soot foreground blocker (emission = 0, soot = 1.5, tau ≈ 2.4 -> exp(-2.4) ≈ 0.09)
  // Slot 1: bright background flame (emission = 4.0, behind at z = -0.35)
  const rows=new Float32Array(32);
  rows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.8}),0);
  rows.set(makeBirthRow({pos:[0,0,-.35],emission:[4.0,1.8,.5],interval:.4}),16);
  seed(rows);
  for(const depthMode of [1,2]){
   const cfg={depthMode,depthSlices:8,depthScale:1,radius:.55,opacity:1.0,gain:.7};
   const base=await withGpuErrorScopes(device,'Pass2 baseline mode='+depthMode,()=>draw(0,{...cfg,detailStrength:0}));
   const uncarved=await withGpuErrorScopes(device,'Pass2 uncarved mode='+depthMode,()=>draw(0,{...cfg,detailStrength:1,detailTaps:1,detailSmokeCarve:0,detailCoreShift:0}));
   const carved=await withGpuErrorScopes(device,'Pass2 carved mode='+depthMode,()=>draw(0,{...cfg,detailStrength:1,detailTaps:1,detailSmokeCarve:1,detailCoreShift:0}));
   // Measure contrast & peak transmission in central overlap where foreground soot blocks background flame
   const baseStats=ringStats(base,width,height,0,7);
   const carvedStats=ringStats(carved,width,height,0,7);
   const uncarvedMax=Math.max(...ringStats(uncarved,width,height,0,7).vals.map(v=>v.l));
   const baseMax=Math.max(...baseStats.vals.map(v=>v.l));
   const carvedMax=Math.max(...carvedStats.vals.map(v=>v.l));
   assert.ok(baseMax>15,`fixture baseline behind-flame should be visibly transmitted (mode=${depthMode}, baseMax=${baseMax.toFixed(1)})`);
   assert.ok(carvedMax>baseMax+15,`carved foreground soot openings in Pass 2 must transmit brighter behind-flame light (mode=${depthMode}: carvedMax=${carvedMax.toFixed(1)} vs baseMax=${baseMax.toFixed(1)}, uncarvedMax=${uncarvedMax.toFixed(1)})`);
   assert.ok(carvedStats.std>baseStats.std+6,`carved foreground soot must create visible backlit contrast in depthMode=${depthMode} (carvedStd=${carvedStats.std.toFixed(2)} vs baseStd=${baseStats.std.toFixed(2)})`);
  }
 },{state:[0,0,1.5,3]}));
});

test('2-tap chord differs measurably from 1-tap and Pause+Orbit changes 3D carrier view without mutating records',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw,setCamera})=>{
  seed(makeBirthRow({pos:[0,0,0],emission:[1.2,.5,.15]}));
  const oneTap=await withGpuErrorScopes(device,'1-tap detail',()=>draw(0,{radius:.6,detailStrength:1,detailTaps:1,detailScale:2.0,detailCoreShift:.5}));
  const twoTap=await withGpuErrorScopes(device,'2-tap chord detail',()=>draw(0,{radius:.6,detailStrength:1,detailTaps:2,detailScale:2.0,detailCoreShift:.5}));
  const recordsBefore=(await owner.sample()).records;
  let tapDiffSum=0,tapDiffMax=0;
  for(let i=0;i<oneTap.length;i+=4){
   const d=Math.abs(oneTap[i]-twoTap[i])+Math.abs(oneTap[i+1]-twoTap[i+1])+Math.abs(oneTap[i+2]-twoTap[i+2]);
   tapDiffSum+=d;tapDiffMax=Math.max(tapDiffMax,d);
  }
  assert.ok(tapDiffMax>=8&&tapDiffSum>200,`2-tap ellipsoid chord must differ measurably from 1-tap slice (max=${tapDiffMax}, sum=${tapDiffSum})`);
  // Orbit camera by 35 degrees on held step 0
  const theta=35*Math.PI/180;
  setCamera([2.5*Math.sin(theta),.3,2.5*Math.cos(theta)]);
  const orbited=await withGpuErrorScopes(device,'orbited 2-tap detail',()=>draw(0,{radius:.6,detailStrength:1,detailTaps:2,detailScale:2.0,detailCoreShift:.5}));
  let orbitDiff=0;
  for(let i=0;i<twoTap.length;i+=4)orbitDiff+=Math.abs(orbited[i]-twoTap[i]);
  assert.ok(orbitDiff>150,`orbiting camera around paused carrier must traverse 3D interior (diff=${orbitDiff})`);
  assert.deepEqual((await owner.sample()).records,recordsBefore,'orbiting detail view must not mutate held carrier records');
 },{state:[0,0,.6,3]}));
});

test('attenuated-contrast burial fade collapses dim buried smoke to smooth 0-tap while keeping bright HDR flame crisp',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw})=>{
  // Foreground uniform soot curtain (detailSmokeCarve = 0 so foreground tau ≈ 2.9 -> exp(-2.9) ≈ 0.055)
  // Case A: dim buried carrier behind curtain (attenuated linear contrast ~0.012 < 0.02 -> collapses to smooth)
  const dimRows=new Float32Array(48);
  dimRows.set(makeBirthRow({pos:[0,0,.45],emission:[0,0,0],interval:.9}),0);
  dimRows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.9}),16);
  dimRows.set(makeBirthRow({pos:[0,0,-.35],emission:[.9,.55,.25],interval:.3}),32);
  seed(dimRows);
  const cfg={depthMode:1,depthSlices:8,depthScale:1,radius:.6,opacity:1.0,gain:1.0,detailTaps:1,detailScale:1.8,detailCoreShift:.5,detailSmokeCarve:0};
  const dimSmooth=await draw(0,{...cfg,detailStrength:0,detailBurialFade:0});
  const dimNoFade=await draw(0,{...cfg,detailStrength:1,detailBurialFade:0});
  const dimFaded=await draw(0,{...cfg,detailStrength:1,detailBurialFade:1});
  const diff=(a,b)=>{let s=0;for(let i=0;i<a.length;i+=4)s+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);return s;};
  const dimDiffNoFade=diff(dimNoFade,dimSmooth);
  const dimDiffFaded=diff(dimFaded,dimSmooth);
  assert.ok(dimDiffNoFade>40,`un-faded dim carrier behind soot should still show detail variance (diff=${dimDiffNoFade})`);
  assert.ok(dimDiffFaded<dimDiffNoFade*.25,`burial fade must collapse dim buried carrier back toward smooth baseline (fadedDiff=${dimDiffFaded} vs noFadeDiff=${dimDiffNoFade})`);

  // Case B: bright HDR flame behind the EXACT SAME foreground soot curtain -> attenuated contrast >> 0.16 -> retains crisp detail!
  const hdrRows=new Float32Array(48);
  hdrRows.set(makeBirthRow({pos:[0,0,.45],emission:[0,0,0],interval:.9}),0);
  hdrRows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.9}),16);
  hdrRows.set(makeBirthRow({pos:[0,0,-.35],emission:[35,16,5],interval:.3}),32);
  seed(hdrRows);
  const hdrSmooth=await draw(0,{...cfg,detailStrength:0,detailBurialFade:0});
  const hdrNoFade=await draw(0,{...cfg,detailStrength:1,detailBurialFade:0});
  const hdrFaded=await draw(0,{...cfg,detailStrength:1,detailBurialFade:1});
  const hdrDiffNoFade=diff(hdrNoFade,hdrSmooth);
  const hdrDiffFaded=diff(hdrFaded,hdrSmooth);
  assert.ok(hdrDiffNoFade>200,`HDR flame behind soot shows crisp detail without fade (diff=${hdrDiffNoFade})`);
  assert.ok(hdrDiffFaded>hdrDiffNoFade*.75,`attenuated-contrast burial fade must keep bright HDR flame crisp behind the same foreground smoke (fadedDiff=${hdrDiffFaded} vs noFadeDiff=${hdrDiffNoFade})`);
 },{state:[0,0,.8,3]}));
});

test('baked 64^3 3D detail mip pyramid preserves mean = 0.50 across every mip level with non-trivial 3D gradients',()=>{
 const baked=bakeParticleDetailMips(64);
 assert.equal(baked.mipCount,7);
 assert.equal(baked.levels[0].size,64);
 assert.equal(baked.levels.at(-1).size,1);
 for(const level of baked.levels){
  assert.ok(Math.abs(level.mean-.5)<.005,`mip ${level.size}^3 mean drifted from 0.5: ${level.mean}`);
 }
 // Verify mip 0 carries real dynamic range in .w and non-constant 3D gradients in .rgb
 let minA=255,maxA=0,gradVar=0;
 const rgba=baked.levels[0].rgba;
 for(let i=0;i<rgba.length;i+=4){
  const a=rgba[i+3];if(a<minA)minA=a;if(a>maxA)maxA=a;
  gradVar+=Math.abs(rgba[i]-128)+Math.abs(rgba[i+1]-128)+Math.abs(rgba[i+2]-128);
 }
 assert.ok(minA<=10&&maxA>=245,`mip 0 should span full wispy dynamic range (got [${minA}, ${maxA}])`);
 assert.ok(gradVar/(rgba.length/4)>60,'mip 0 .rgb channels should carry non-trivial 3D billow gradients');
});

test('Play-2 volumetric detail composes cleanly with grid extinction assist (fillExtinction > 0) on Metal',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw})=>{
  const grid=device.createTexture({size:[4,4,4],dimension:'3d',format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const voxels=new Float32Array(4*4*4*4);
  for(let i=0;i<64;i++)voxels[i*4+3]=.6;
  device.queue.writeTexture({texture:grid},voxels,{bytesPerRow:64,rowsPerImage:4},[4,4,4]);
  const field={status:'encoded',texture:grid,frame:0,expectedFrame:0,generation:1,coefficientLengthSpace:'volume-local',dimensions:[4,4,4],localMin:[-1,-1,-1],localMax:[1,1,1]};
  try{
   seed(makeBirthRow({pos:[0,0,0],emission:[2.0,.8,.2],interval:1.0}));
   const smooth=await withGpuErrorScopes(device,'grid assist smooth',()=>draw(0,{depthMode:1,depthSlices:8,depthScale:1,fillExtinction:.8,detailStrength:0},{gridExtinction:field}));
   const detailed=await withGpuErrorScopes(device,'grid assist + detail',()=>draw(0,{depthMode:1,depthSlices:8,depthScale:1,fillExtinction:.8,detailStrength:1,detailTaps:2,detailBurialFade:.5},{gridExtinction:field}));
   assert.equal(owner.read().gridAssist.effective,'current-single-grid-extinction');
   assert.equal(owner.read().detail.effective,'active');
   let diff=0;for(let i=0;i<smooth.length;i+=4)diff+=Math.abs(detailed[i]-smooth[i]);
   assert.ok(diff>150,`grid-assisted detail branch must visibly modulate output (diff=${diff})`);
  }finally{grid.destroy();}
 }));
});
