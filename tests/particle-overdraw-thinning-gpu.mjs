// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu,withGpuErrorScopes,evalWgslBatch} from '../tools/shader-herder.mjs';
import {createOpticalParticles,opticalParticleSettings,PARTICLE_BUFFER_ABI_WGSL,PARTICLE_SEED_SELECTION_WGSL} from '../volume-optical-particles.mjs';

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

async function overdrawFixture(d,run,{width=64,height=64,capacity=512,state=[1,1,.2,3],velocity=[0,0,0],eye=[0,0,2.5],transparent=false,depthZeroToOne=false}={}){
 const owner=createOpticalParticles(d,{transparent,indexedQuads:true,fusedResolve:true});
 const births=d.createBuffer({size:capacity*64+128,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const sourceUniform=d.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const grid=actualGrid(d,{state,velocity}),{fine,reactants}=grid;
 const cam=perspectiveLookAt(eye);
 const sf=new Float32Array(60);sf.set(cam.vp);sf.set([0,2,1,0],28);d.queue.writeBuffer(sourceUniform,0,sf);
 const target=d.createTexture({size:[width,height],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
 const depth=d.createTexture({size:[width,height],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
 const camera=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,1,1,0,0,0,1,0]);
 const bytesPerRow=Math.ceil(width*4/256)*256;
 const source={buffer:births,uniform:sourceUniform,width,height,pixels:capacity,samples:capacity,step:0,backtrace:1,reactionStepScale:1,viewProj:cam.vp};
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
   invViewProj:currentInverse,depthZeroToOne,
   settings:{enabled:true,acquisitionMode:1,capacity,acquisitionSamples:capacity,refresh:0,exchangeStrength:0,stateLife:0,stretch:1,radius:.5,gain:.4,opacity:1,scatteredGain:0,...settings},
   cameraValues:camera,depth,identity:'overdraw-fixture',material:{sharedIncidentEnabled:false},...extra,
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

function meanLuma(rgba){
 let sum=0;
 const n=rgba.length/4;
 for(let i=0;i<rgba.length;i+=4)sum+=(.2126*rgba[i]+.7152*rgba[i+1]+.0722*rgba[i+2])/255;
 return sum/n;
}

function maxChannelDiff(a,b){
 let m=0;
 for(let i=0;i<a.length;i+=4)for(let c=0;c<3;c++)m=Math.max(m,Math.abs(a[i+c]-b[i+c]));
 return m;
}

function hash01(i){
 let x=(i+1)*0x45d9f3b;
 x=((x>>>16)^x)*0x45d9f3b;
 x=(x>>>16)^x;
 return (x>>>0)/4294967296;
}

test('overdraw thinning and tight support settings default off, validate cleanly and never reset the pool',async()=>{
 const d=opticalParticleSettings();
 assert.equal(d.tightSupportCutoff,0);
 assert.equal(d.overdrawTargetPx,0);
 assert.equal(d.overdrawThinStrength,1);
 assert.equal(d.overdrawMinKeep,.05);
 assert.equal(d.overdrawMaxTau,.5);
 for(const bad of [
  {tightSupportCutoff:-.001},
  {tightSupportCutoff:NaN},
  {overdrawTargetPx:-1},
  {overdrawThinStrength:-.1},
  {overdrawThinStrength:1.1},
  {overdrawMinKeep:0},
  {overdrawMinKeep:-.05},
  {overdrawMinKeep:1.2},
  {overdrawMaxTau:0},
  {overdrawMaxTau:-.2},
 ]){
  assert.throws(()=>opticalParticleSettings(bad),`invalid setting ${JSON.stringify(bad)} must throw`);
 }
 await withKaminosGpu(async({device})=>{
  await overdrawFixture(device,async({owner,seed,draw})=>{
   seed(makeBirthRow({}));
   await draw(0,{});
   assert.equal(owner.needsReset({width:64,height:64,step:0,identity:'overdraw-fixture',settings:{enabled:true,acquisitionMode:1,capacity:512,acquisitionSamples:512,tightSupportCutoff:.005,overdrawTargetPx:16,overdrawThinStrength:.8,overdrawMinKeep:.1,overdrawMaxTau:.4}}),false,'live overdraw edits must preserve retained carriers');
  });
 });
});

test('overdraw optimizations default off with zero extra memory and exact baseline parity across depth modes',async()=>{
 await withKaminosGpu(async({device})=>{
  await withGpuErrorScopes(device,'overdraw baseline parity',async()=>{
   await overdrawFixture(device,async({owner,seed,draw})=>{
    const rows=[];
    for(let i=0;i<16;i++)rows.push(...makeBirthRow({pos:[(i%4-1.5)*.15,(Math.floor(i/4)-1.5)*.15,0],emission:[.3,.12,.03],pitch:.4,interval:.5}));
    seed(rows);
    for(const depthMode of [0,1,2]){
     const a=await draw(0,{depthMode,depthSlices:8,depthScale:.5});
     const state=owner.read();
     assert.equal(state.overdraw.effective,'off');
     assert.equal(state.overdraw.bytes,0);
     const b=await draw(0,{depthMode,depthSlices:8,depthScale:.5,tightSupportCutoff:0,overdrawTargetPx:0});
     assert.deepEqual(a,b,`default off must match explicit zero settings byte-for-byte in depthMode ${depthMode}`);
    }
   },{width:32,height:32,capacity:32});
  });
 });
});

test('production WGSL overdraw thinning and tight support math satisfy exact analytical and unbiased statistical invariants on GPU',async()=>{
 const mod=await import('../volume-optical-particles.mjs');
 assert.equal(typeof mod.PARTICLE_OVERDRAW_MATH_WGSL,'string','volume-optical-particles must expose PARTICLE_OVERDRAW_MATH_WGSL for direct GPU execution');
 await withKaminosGpu(async ctx=>{
  // 1. Tight support radius analytical checks (Gaussian mode=0, generalized falloff mode=1, depositOnly zero-soot cull, detailBoost protection)
  const rInputs=[
   // [lightMax, scatterMax, tau, falloffE, falloffT, mode, cutoff, boostE, boostT, depositOnly]
   [1.0, 0.0, 0.5, 1.0, 1.0, 0.0, 0.0,   1.0, 1.0, 0.0], // cutoff=0 -> 2.5
   [0.001, 0.0, 0.001, 1.0, 1.0, 0.0, 0.002, 1.0, 1.0, 0.0], // peak <= cutoff -> 0.0
   [5.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.002, 1.0, 1.0, 1.0], // depositOnly with tau=0 -> 0.0 (culls pure flame in Pass 2!)
   [0.02, 0.0, 0.0, 1.0, 1.0, 0.0, 0.002, 1.0, 1.0, 0.0], // Gaussian r = sqrt(2*ln(10)) = 2.145966
   [0.02, 0.0, 0.0, 1.0, 1.0, 0.0, 0.002, 2.0, 1.0, 0.0], // detailBoostE=2 -> sqrt(2*ln(20)) = 2.447747
   [0.02, 0.0, 0.0, 2.0, 1.0, 1.0, 0.002, 1.0, 1.0, 0.0], // generalized falloff=2 -> (2*ln(10))^(1/4) = 1.464912
   [100.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.002, 1.0, 1.0, 0.0], // clamped at 2.5
  ];
  const preamble=PARTICLE_BUFFER_ABI_WGSL+PARTICLE_SEED_SELECTION_WGSL+mod.PARTICLE_OVERDRAW_MATH_WGSL;
  const radii=await evalWgslBatch(ctx,{
   preamble,
   argTypes:['f32','f32','f32','f32','f32','f32','f32','f32','f32','f32'],
   returnType:'f32',
   body:`
    let light=vec3<f32>(arg0,0.0,0.0);
    let scatter=vec3<f32>(arg1,0.0,0.0);
    let kE=vec4<f32>(arg3,0.0,1.0,0.0);
    let kT=vec4<f32>(arg4,0.0,1.0,arg5);
    let bounds=vec4<f32>(arg6,arg7,arg8,0.0);
    return particleTightSupportRadius(light,scatter,arg2,kE,kT,bounds,arg9>0.5);
   `,
   inputs:rInputs,
  });
  const expected=[2.5,0.0,0.0,Math.sqrt(2*Math.log(10)),Math.sqrt(2*Math.log(20)),Math.pow(2*Math.log(10),.25),2.5];
  for(let i=0;i<expected.length;i++){
   assert.ok(Math.abs(radii[i]-expected[i])<1e-4,`tight support case ${i}: got ${radii[i]}, expected ${expected[i]}`);
  }

  // 2. Keep probability: small carriers kept, area scaling, minKeep floor, tauCap self-opacity floor
  const pInputs=[
   // [major, minor, peakTau, targetSigma, strength, minKeep, maxTau]
   [2.0, 2.0, 0.01, 3.0, 1.0, 0.05, 0.5],  // effSigma=2 <= 3 -> 1.0
   [6.0, 6.0, 0.01, 3.0, 1.0, 0.05, 0.5],  // ratio=0.5 -> 0.25
   [12.0, 3.0, 0.01, 3.0, 1.0, 0.05, 0.5], // anisotropic effSigma=sqrt(36)=6 -> 0.25 (area-exact!)
   [6.0, 6.0, 0.01, 3.0, 0.5, 0.05, 0.5],  // strength=0.5 -> 0.5
   [60.0, 60.0, 0.001, 3.0, 1.0, 0.05, 0.5], // hits minKeep=0.05
   [60.0, 60.0, 0.15, 3.0, 1.0, 0.05, 0.5],  // hits tauFloor = 0.15/0.5 = 0.30
   [60.0, 60.0, 0.60, 3.0, 1.0, 0.05, 0.5],  // opaque hero >= maxTau -> 1.0 (never dropped!)
  ];
  const probs=await evalWgslBatch(ctx,{
   preamble,
   argTypes:['f32','f32','f32','f32','f32','f32','f32'],
   returnType:'f32',
   body:`return particleOverdrawKeepProb(arg0,arg1,arg2,vec4<f32>(arg3,arg4,arg5,arg6));`,
   inputs:pInputs,
  });
  const expectedP=[1.0,0.25,0.25,0.5,0.05,0.30,1.0];
  for(let i=0;i<expectedP.length;i++){
   assert.ok(Math.abs(probs[i]-expectedP[i])<1e-4,`keepProb case ${i}: got ${probs[i]}, expected ${expectedP[i]}`);
  }

  // 3. Exact unbiased expectation E[thinWeight] == 1.0 and statistical independence from visiblePercent (particleSelected)
  const N=4096;
  const sampleInputs=[];
  for(let i=0;i<N;i++)sampleInputs.push([i,(i%17)+1]);
  for(const effSigma of [8.485281, 6.0, 3.872983, 3.127716]){ // pKeep ~ 0.125, 0.25, 0.60, 0.92 at target=3.0
   const rows=await evalWgslBatch(ctx,{
    preamble,
    argTypes:['u32','u32'],
    returnType:'vec2<f32>',
    body:`
     let w=particleOverdrawThinWeight(arg0,arg1,${effSigma},${effSigma},0.001,vec4<f32>(3.0,1.0,0.05,0.5));
     let vis=select(0.0,1.0,particleSelected(arg0,arg1,0.25));
     return vec2<f32>(w,vis);
    `,
    inputs:sampleInputs,
   });
   let sum=0,culled=0,visCount=0,visSum=0;
   for(const [w,vis] of rows){
    sum+=w;
    if(w===0)culled++;
    if(vis>.5){visCount++;visSum+=w;}
   }
   const mean=sum/N,visMean=visSum/visCount;
   const pExact=(3/effSigma)**2,h=Math.min(.2*pExact,1-pExact);
   assert.ok(Math.abs(mean-1)<.05,`expected unbiased E[w]=1 for p=${pExact.toFixed(3)}, got ${mean.toFixed(4)}`);
   assert.ok(Math.abs(visMean-1)<.09,`thinning must stay unbiased when visiblePercent=25% (p=${pExact.toFixed(3)}, conditional mean=${visMean.toFixed(4)})`);
   assert.ok(Math.abs(culled/N-(1-(pExact+h)))<.03,`cull fraction ${(culled/N).toFixed(3)} should match 1-(p+h)=${(1-(pExact+h)).toFixed(3)}`);
  }

  // 4. C1 smooth fade continuity across zoom (no hard binary step pop!)
  const sweep=[];
  for(let k=0;k<=100;k++)sweep.push([3.0+k*0.12]); // effSigma 3 -> 15
  const curve=await evalWgslBatch(ctx,{
   preamble,
   argTypes:['f32'],
   returnType:'f32',
   body:`return particleOverdrawThinWeight(42u,3u,arg0,arg0,0.001,vec4<f32>(3.0,1.0,0.05,0.5));`,
   inputs:sweep,
  });
  let maxJump=0;
  for(let i=1;i<curve.length;i++)maxJump=Math.max(maxJump,Math.abs(curve[i]-curve[i-1]));
  assert.ok(curve[0]===1&&curve.at(-1)===0,'tracked carrier must start kept at small size and cull at large size');
  assert.ok(maxJump<.6,`smooth fade band must avoid hard binary pop (max adjacent step jump=${maxJump.toFixed(3)})`);
 });
});

test('tightSupportCutoff matches baseline pixels closely across depth modes, coarse depthScale, generalized falloff and Play-2 detail, while culling sub-cutoff dim carriers',async()=>{
 await withKaminosGpu(async({device})=>{
  await withGpuErrorScopes(device,'tightSupportCutoff render',async()=>{
   await overdrawFixture(device,async({owner,seed,draw})=>{
    const rows=[];
    for(let i=0;i<24;i++){
     const a=i/24*Math.PI*2;
     rows.push(...makeBirthRow({pos:[Math.cos(a)*.25,Math.sin(a)*.25,(i%3-1)*.08],emission:[.65,.24,.06],pitch:.55,interval:.6}));
    }
    seed(rows);
    for(const cfg of [
     {depthMode:0,radius:.9,detailStrength:0},
     {depthMode:1,depthSlices:8,depthScale:.25,radius:.9,detailStrength:0},
     {depthMode:1,depthSlices:8,depthScale:.5,radius:.9,profileMode:1,emissionFalloff:1.5,extinctionFalloff:.75,detailStrength:0},
     {depthMode:1,depthSlices:8,depthScale:.5,radius:.9,detailStrength:.8,detailSpace:0,detailSmokeCarve:.8},
    ]){
     const base=await draw(0,{...cfg,tightSupportCutoff:0});
     const tight=await draw(0,{...cfg,tightSupportCutoff:.0005});
     assert.equal(owner.read().overdraw.tightSupport,'active');
     const maxDiff=maxChannelDiff(base,tight);
     const lBase=meanLuma(base),lTight=meanLuma(tight);
     assert.ok(lBase>.02,'fixture must produce visible flame');
     assert.ok(maxDiff<=5,`tightSupportCutoff=0.0005 must match untrimmed pixels closely (maxDiff=${maxDiff} for ${JSON.stringify(cfg)})`);
     assert.ok(Math.abs(lTight-lBase)/lBase<.01,`tightSupportCutoff=0.0005 must preserve total brightness (base=${lBase.toFixed(4)}, tight=${lTight.toFixed(4)})`);
    }
    // Single very dim carrier below tightSupportCutoff is culled completely (byte-identical to empty canvas)
    seed(makeBirthRow({pos:[0,0,0],emission:[.15,.07,.02],pitch:.5,interval:.2}));
    const dimEmpty=await draw(0,{depthMode:0,radius:.8,gain:1,opacity:0,visiblePercent:0});
    const dimBase=await draw(0,{depthMode:0,radius:.8,gain:1,opacity:0,tightSupportCutoff:0});
    const dimCulled=await draw(0,{depthMode:0,radius:.8,gain:1,opacity:0,tightSupportCutoff:.05});
    assert.ok(meanLuma(dimBase)>meanLuma(dimEmpty)+.005,'dim carrier is visible at tightSupportCutoff=0');
    assert.deepEqual(dimCulled,dimEmpty,'carrier with peak below tightSupportCutoff must be culled completely');
    // Pure-flame zero-soot carrier in depthMode=1 (Pass 2 depositOnly culls rT=0 while Pass 4 renders normally)
    seed(makeBirthRow({pos:[0,0,0],emission:[1.2,.45,.12],pitch:.5,interval:.5}));
    const flameBase=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:.9,gain:.6,opacity:0,tightSupportCutoff:0});
    const flameTight=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:.9,gain:.6,opacity:0,tightSupportCutoff:.0005});
    assert.ok(meanLuma(flameBase)>.05,'pure-flame carrier is clearly visible');
    assert.ok(maxChannelDiff(flameBase,flameTight)<=3,'Pass-2 zero-soot culling must preserve pure-flame Pass-4 rendering');
   },{width:48,height:48,capacity:32,state:[1,1,.35,3]});
  });
 });
});

test('overdraw-driven stochastic thinning conserves radiance and depth-sliced extinction deterministically, respects maxTau, and stays unbiased with visiblePercent',async()=>{
 await withKaminosGpu(async({device})=>{
  await withGpuErrorScopes(device,'overdraw stochastic thinning',async()=>{
   // Dense cloud of 2048 overlapping large thin carriers (mirrors 100k emitter regime with tight Monte Carlo variance)
   await overdrawFixture(device,async({owner,seed,draw,setCamera})=>{
    const rows=[];
    for(let i=0;i<2048;i++){
     const x=(hash01(i*3)-.5)*.65;
     const y=(hash01(i*3+1)-.5)*.65;
     const z=(hash01(i*3+2)-.5)*.45;
     rows.push(...makeBirthRow({pos:[x,y,z],emission:[.02,.008,.002],pitch:.5,interval:.08}));
    }
    seed(rows);
    for(const cfg of [
     {depthMode:0},
     {depthMode:1,depthSlices:8,depthScale:.25},
     {depthMode:1,depthSlices:8,depthScale:1},
     {depthMode:2,depthSlices:8,depthScale:.5},
    ]){
     const base=await draw(0,{...cfg,radius:.75,maxFootprint:0,gain:.35,opacity:.4,overdrawTargetPx:0});
     const thinned=await draw(0,{...cfg,radius:.75,maxFootprint:0,gain:.35,opacity:.4,overdrawTargetPx:20,overdrawThinStrength:1,overdrawMinKeep:.05,overdrawMaxTau:.5});
     const thinnedRepeat=await draw(0,{...cfg,radius:.75,maxFootprint:0,gain:.35,opacity:.4,overdrawTargetPx:20,overdrawThinStrength:1,overdrawMinKeep:.05,overdrawMaxTau:.5});
     assert.equal(owner.read().overdraw.thinning,'active');
     assert.deepEqual(thinned,thinnedRepeat,`held frame must be byte-for-byte deterministic in depthMode ${cfg.depthMode}`);
     const lBase=meanLuma(base),lThin=meanLuma(thinned);
     assert.ok(lBase>.03,`baseline cloud must be clearly visible (lBase=${lBase.toFixed(4)})`);
     const relErr=Math.abs(lThin-lBase)/lBase;
     assert.ok(relErr<.14,`overdraw thinning must conserve expected brightness/extinction in ${JSON.stringify(cfg)} (base=${lBase.toFixed(4)}, thin=${lThin.toFixed(4)}, relErr=${(relErr*100).toFixed(1)}%)`);
    }

    // Unbiased composition with visiblePercent=25% (independent hash salt)
    const visBase=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:.75,maxFootprint:0,gain:.8,opacity:.3,visiblePercent:25,overdrawTargetPx:0});
    const visThin=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:.75,maxFootprint:0,gain:.8,opacity:.3,visiblePercent:25,overdrawTargetPx:20,overdrawThinStrength:1,overdrawMinKeep:.05,overdrawMaxTau:.5});
    const lVisBase=meanLuma(visBase),lVisThin=meanLuma(visThin);
    assert.ok(Math.abs(lVisThin-lVisBase)/Math.max(lVisBase,1e-4)<.2,`thinning with visiblePercent=25% must not bias brightness (base=${lVisBase.toFixed(4)}, thin=${lVisThin.toFixed(4)})`);

    // Pause + Orbit zoom invariance: zooming closer executes cleanly with finite output
    setCamera([0,0,1.4]);
    const zoomed=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:.75,maxFootprint:0,gain:.35,opacity:.4,overdrawTargetPx:20,tightSupportCutoff:.0005});
    assert.ok(meanLuma(zoomed)>.02,'zoomed thinned view remains bright and finite');
   },{width:64,height:64,capacity:2048,state:[1,1,.4,3]});

   // Backlit smoke screen: 16 bright hero flame carriers (peakEmit >= 2*maxTau => preserved at p=1 even when opacity=0)
   // behind 1008 large non-emissive foreground smoke carriers (thinned aggressively, conserving Pass-2 attenuation).
   await overdrawFixture(device,async({seed,draw})=>{
    const rows=[];
    for(let i=0;i<16;i++){
     const x=(i%4-1.5)*.16,y=(Math.floor(i/4)-1.5)*.16;
     rows.push(...makeBirthRow({pos:[x,y,-.5],emission:[3.0,1.3,.4],pitch:.5,interval:.9}));
    }
    for(let i=0;i<1008;i++){
     const x=(hash01(i*7+100)-.5)*.7,y=(hash01(i*7+101)-.5)*.7,z=.25+(hash01(i*7+102)-.5)*.2;
     rows.push(...makeBirthRow({pos:[x,y,z],emission:[0,0,0],pitch:.5,interval:.015}));
    }
    seed(rows);
    const clearBase=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:1.0,maxFootprint:0,gain:.4,opacity:0,overdrawTargetPx:0});
    const clearThin=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:1.0,maxFootprint:0,gain:.4,opacity:0,overdrawTargetPx:16,overdrawThinStrength:1,overdrawMinKeep:.05,overdrawMaxTau:.5});
    assert.deepEqual(clearThin,clearBase,'bright pure-emission hero carriers above 2*maxTau must stay 100% preserved even when opacity=0');
    const lClear=meanLuma(clearBase);
    const smokeBase=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:1.0,maxFootprint:0,gain:.4,opacity:.22,overdrawTargetPx:0});
    const smokeThin=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:1.0,maxFootprint:0,gain:.4,opacity:.22,overdrawTargetPx:16,overdrawThinStrength:1,overdrawMinKeep:.05,overdrawMaxTau:.5});
    const lBase=meanLuma(smokeBase),lThin=meanLuma(smokeThin);
    assert.ok(lBase<lClear*.75,`foreground smoke must measurably attenuate backlit flame (clear=${lClear.toFixed(4)}, occluded=${lBase.toFixed(4)})`);
    assert.ok(Math.abs(lThin-lBase)/lBase<.12,`thinned foreground smoke must conserve Pass-2 backlit attenuation (base=${lBase.toFixed(4)}, thin=${lThin.toFixed(4)})`);
   },{width:64,height:64,capacity:1024,state:[1,1,.6,3]});

   // Sparse opaque hero carriers (peakTau >= overdrawMaxTau): must NEVER be dropped!
   await overdrawFixture(device,async({owner,seed,draw})=>{
    const rows=[];
    for(let i=0;i<8;i++)rows.push(...makeBirthRow({pos:[(i%4-1.5)*.2,(Math.floor(i/4)-.5)*.2,0],emission:[.35,.15,.04],pitch:.5,interval:1.2}));
    seed(rows);
    const base=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:1.1,maxFootprint:0,gain:.5,opacity:2.0,overdrawTargetPx:0});
    const guarded=await draw(0,{depthMode:1,depthSlices:8,depthScale:.5,radius:1.1,maxFootprint:0,gain:.5,opacity:2.0,overdrawTargetPx:10,overdrawThinStrength:1,overdrawMinKeep:.05,overdrawMaxTau:.5});
    assert.equal(owner.read().overdraw.thinning,'active');
    assert.deepEqual(guarded,base,'opaque hero carriers above overdrawMaxTau must never be dropped or bricked');
   },{width:48,height:48,capacity:16,state:[1,1,.6,3]});
  });
 });
});

test('overdraw thinning + tight support compose cleanly with Play-2 volumetric detail, depthZeroToOne, debugView bypass and showSeedNeighbors bypass',async()=>{
 await withKaminosGpu(async({device})=>{
  await withGpuErrorScopes(device,'overdraw + Play-2 composition',async()=>{
   for(const depthZeroToOne of [false,true]){
    await overdrawFixture(device,async({owner,seed,draw})=>{
     const rows=[];
     for(let i=0;i<64;i++)rows.push(...makeBirthRow({pos:[(hash01(i*2)-.5)*.5,(hash01(i*2+1)-.5)*.5,0],emission:[.25,.1,.025],pitch:.5,interval:.3}));
     seed(rows);
     for(const detailSpace of [0,1]){
      for(const depthMode of [0,1,2]){
       const px=await draw(0,{depthMode,depthSlices:8,depthScale:.25,radius:1.0,maxFootprint:0,detailStrength:.85,detailSpace,detailTaps:0,detailBurialFade:.4,overdrawTargetPx:12,tightSupportCutoff:.002});
       const st=owner.read();
       assert.equal(st.detail.effective,'active');
       assert.equal(st.overdraw.effective,'active');
       assert.equal(st.overdraw.thinning,'active');
       assert.equal(st.overdraw.tightSupport,'active');
       assert.ok(meanLuma(px)>.01,`combined Play-2 + overdraw must render visibly (depthZeroToOne=${depthZeroToOne}, space=${detailSpace}, depthMode=${depthMode})`);
      }
     }
     // debugView > 0 bypasses overdraw optimizations cleanly
     const dbgBase=await draw(0,{depthMode:0,debugView:2,radius:1.0,overdrawTargetPx:0,tightSupportCutoff:0});
     const dbgOver=await draw(0,{depthMode:0,debugView:2,radius:1.0,overdrawTargetPx:10,tightSupportCutoff:.05});
     assert.equal(owner.read().overdraw.effective,'off');
     assert.deepEqual(dbgOver,dbgBase,'diagnostic debugView must bypass overdraw thinning and tight support');
     // showSeedNeighbors (paused) bypasses stochastic thinning so all neighbors stay visible
     await draw(0,{depthMode:0,showSeedNeighbors:true,radius:1.0,overdrawTargetPx:10,tightSupportCutoff:.002},{inspectionPaused:true});
     assert.equal(owner.read().overdraw.thinning,'off');
     assert.equal(owner.read().overdraw.tightSupport,'active');
    },{width:48,height:48,capacity:64,depthZeroToOne});
   }
  });
 });
});
