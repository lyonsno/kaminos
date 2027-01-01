// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu,withGpuErrorScopes,evalWgslBatch} from '../tools/shader-herder.mjs';
import {SPARK_PROFILE_WGSL} from '../src/volume-emission-shutter.mjs';
import {createOpticalParticles,opticalParticleSettings} from '../src/volume-optical-particles.mjs';
import {bakeParticleDetailMips} from '../src/volume-particle-detail.mjs';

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
 return {fine,reactants,setVelocity(v){
  for(let i=0;i<8;i++)material.set(v,i*16);
  d.queue.writeBuffer(fine,0,material);
 },dispose(){fine.destroy();reactants.destroy();}};
}

async function detailFixture(d,run,{width=32,height=32,capacity=16,state=[1,1,.2,3],velocity=[0,0,0],eye=[0,0,2.5],transparent=false,depthZeroToOne=false,sceneDepth=1}={}){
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
 const setViewProj=(vp,inverse)=>{source.viewProj=vp;currentInverse=inverse;};
 const seed=rows=>{
  const padded=new Float32Array(capacity*16);padded.set(rows);
  d.queue.writeBuffer(births,0,padded);owner.reset();
 };
 const draw=async(step=0,settings={},extra={})=>{
  source.step=step;
  const e=d.createCommandEncoder();
  const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:sceneDepth,depthStoreOp:'store'}});dp.end();
  owner.encode(e,{
   view:target.createView(),format:'rgba8unorm',source,fine,reactants,dims:[2,2,2],
   invViewProj:currentInverse,depthZeroToOne,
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
 try{await run({owner,seed,draw,setCamera,setViewProj,setVelocity:grid.setVelocity,width,height});}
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

test('uniform spark capsules have finite nonnegative unit optical weight at zero and long travel',async()=>{
 await withKaminosGpu(async ctx=>{
  for(const [radius,travel] of [[1,0],[.35,1],[.35,12]]){
   const r=2.5*radius,n=64,dx=(travel+2*r)/n,dy=2*r/n,inputs=[];
   for(let y=0;y<n;y++)for(let x=0;x<n;x++)inputs.push([-r+(x+.5)*dx,-r+(y+.5)*dy,radius,travel]);
   const samples=await evalWgslBatch(ctx,{preamble:SPARK_PROFILE_WGSL,argTypes:['f32','f32','f32','f32'],returnType:'f32',body:'let x=arg0-clamp(arg0,0.0,arg3);return sparkFootprint(vec2<f32>(x,arg1),arg2,arg3);',inputs});
   let sum=0;for(const v of samples){const value=Number(v);assert.ok(Number.isFinite(value)&&value>=0);sum+=value;}
   assert.ok(Math.abs(sum*dx*dy-1)<.002);
  }
 });
});
test('slice visibility reproduces the cumulative draw and switches safely on a held flame',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw})=>{
  seed([ ...makeBirthRow({pos:[0,0,.35],pitch:.35,emission:[0,0,0]}),
   ...makeBirthRow({pos:[0,0,-.35],pitch:.3}),...makeBirthRow({pos:[.1,0,0],pitch:.3}) ]);
  const cfg={depthMode:1,depthSlices:7,depthScale:.5,shutterSteps:2,reactionEnabled:false};
  await draw(0,cfg);await draw(1,cfg);
  for(const change of [{},{shutterStyle:1},{shutterSteps:0,depthSlices:1},{shutterSteps:0,depthScale:1}]){
   const s={...cfg,...change};
   const reference=await draw(1,{...s,precomputeVisibility:false});
   assert.ok(reference.some((v,i)=>i%4!==3&&v>0));
   assert.equal(owner.read().depthField.precomputed,false);
   const fast=await draw(1,s);
   assert.equal(owner.read().depthField.precomputed,true);
   assert.deepEqual(fast,reference);
   assert.deepEqual(await draw(1,{...s,precomputeVisibility:false}),reference);
  }
  for(const change of [{depthMode:2},{detailStrength:.4}]){
   await draw(1,{...cfg,...change});assert.equal(owner.read().depthField.precomputed,false);
  }
  await draw(1,{...cfg,debugView:1});assert.equal(owner.read().depthField,null);
 },{velocity:[.07,0,0],transparent:true}));
});

test('shutter with tight support and thinning disabled draws both with and without travel',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw})=>{
  seed(Array.from({length:16},()=>makeBirthRow({pitch:.15})).flat());
  for(const shutterSteps of [2,0]){
   const pixels=await withGpuErrorScopes(device,'tight support on the smoke pass only',()=>draw(0,{
    depthMode:1,shutterSteps,shutterFraction:.5,tightSupportCutoff:.1,overdrawTargetPx:10,overdrawThinStrength:0,
   }));
   assert.ok(pixels.some((x,i)=>i%4!==3&&x>0));
  }
 }));
});

test('dim trail suppression fades intrinsic emission while leaving the current smoke image and history intact',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw})=>{
  seed(makeBirthRow({pos:[-.35,0,0],pitch:.12,emission:[0,.5,0],scattered:[.2,0,0]}));
  const cfg={shutterSteps:2,shutterWidths:4,flow:1,gain:1,scatteredGain:1,reactionEnabled:false,depthMode:1};
  await draw(0,cfg);await draw(1,cfg);const light=await draw(2,cfg);
  const before=(await owner.sample()).records;
  const suppressed=await draw(2,{...cfg,shutterCutoffMicro:600000});
  const faded=await draw(2,{...cfg,shutterCutoffMicro:250000,shutterFadeMicro:500000});
  const green=p=>p.reduce((sum,x,i)=>i%4===1?sum+x:sum,0);
  assert.ok(green(light)>green(faded)&&green(faded)>green(suppressed),'adjustable rolloff changes the moving green trail');
  assert.deepEqual(suppressed,await draw(2,{...cfg,gain:0}),'smoke and scattered light remain');
  assert.ok(suppressed.some((x,i)=>i%4===3&&x>0));
  assert.deepEqual(await draw(2,{...cfg,shutterCutoffMicro:1}),light);
  assert.deepEqual(await draw(2,cfg),light);
  assert.deepEqual((await owner.sample()).records,before);
  const sampled={...cfg,shutterSteps:0,shutterFraction:.5};
  assert.deepEqual(await draw(2,sampled),await draw(2,{...sampled,shutterCutoffMicro:600000}));
 },{width:64,velocity:[.16,0,0],transparent:true}));
});

test('dim trail cutoff protects a hot tail after the carrier goes dark',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw})=>{
  seed(makeBirthRow({pitch:.18,emission:[1,0,0]}));
  const cfg={shutterSteps:2,gain:1,shutterWidths:4,reactionEnabled:true};
  await draw(0,cfg);await draw(1,cfg);const tail=await draw(2,cfg);
  assert.equal((await owner.sample()).records[8],0);
  assert.ok(tail.some((x,i)=>i%4===0&&x>0),'the oldest observation still shines');
  assert.deepEqual(await draw(2,{...cfg,shutterCutoffMicro:500000}),tail);
  const dark=await draw(2,{...cfg,shutterCutoffMicro:1500000});
  assert.ok(!dark.some((x,i)=>i%4===0&&x>0));
 },{state:[0,0,0,3],velocity:[.1,0,0],transparent:true}));
});

test('a thin carrier presents a broad face and narrow edge through the production shutter',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,setCamera,width})=>{
  seed(makeBirthRow({pitch:.45}));
  const cfg={radius:.6,stretch:1,thicknessRadius:.1,pixelFloor:0,reactionEnabled:false,opacity:0,shutterSteps:2};
  const breadth=image=>{const columns=new Set();for(let i=0;i<image.length;i+=4)if(image[i]>1)columns.add((i/4)%width);return columns.size;};
  const face=breadth(await draw(0,cfg));setCamera([2.5,0,0]);
  const edge=breadth(await draw(0,cfg));
  assert.ok(edge>0&&edge<face*.3,'thin edge must rotate into view: '+JSON.stringify({face,edge}));
  const wide=breadth(await draw(0,{...cfg,thicknessRadius:cfg.radius}));
  assert.ok(Math.abs(wide-face)<=2);
 },{width:96,height:96,transparent:true}));
});

// Hold one birth at the origin. Move the camera with its transported frame
// so the local pattern must stay fixed, including the two-tap chord.
async function checkRibbonDetail(turns,thicknessRadius=.1){
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw,setVelocity,setViewProj})=>{
  seed(makeBirthRow());
  const cfg={flow:0,flowAlignment:1,reactionEnabled:false,radius:.5,stretch:.7,thicknessRadius,
   detailStrength:1,detailTaps:2,detailSpace:0,detailSmokeCarve:.8,depthMode:1,depthScale:1};
  const delta=(a,b)=>a.reduce((n,x,i)=>n+Math.abs(x-b[i]),0);
  const first=await draw(0,cfg),contrast=delta(first,await draw(0,{...cfg,detailStrength:0}));
  assert.ok(contrast>1000,'reference must visibly exercise the material pattern');
  let step=0;
  for(const [velocity,eye,up] of turns){
   setVelocity(velocity);
   if(eye){const cam=perspectiveLookAt(eye,[0,0,0],up);setViewProj(cam.vp,cam.inverse);}
   const next=await draw(++step,cfg);
   const {records}=await owner.sample();
   assert.deepEqual(Array.from(records.slice(0,4)),[0,0,0,1+step],'the same birth must survive in slot zero');
   if(eye)assert.ok(delta(first,next)<contrast*.05,`local detail moved by ${delta(first,next)} of ${contrast} after step ${step}`);
  }
 },{width:80,height:80,state:[0,0,.4,3]}));
}
test('material detail co-rotates through a carried quarter turn',async()=>{
 await checkRibbonDetail([[[1,0,0]],[[0,0,1]],[[0,1,0],[-2.5,0,0],[0,1,0]]]);
});
test('circular detail also co-rotates through a carried quarter turn',async()=>{
 await checkRibbonDetail([[[1,0,0]],[[0,0,1]],[[0,1,0],[-2.5,0,0],[0,1,0]]],.5);
});

for(const advance of [false,true])test('equal transverse radii retain a rolled detail pattern '+(advance?'on advance':'while held'),async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({owner,seed,draw,setVelocity})=>{
  seed(makeBirthRow());
  const cfg={flow:0,flowAlignment:1,reactionEnabled:false,acquisitionEnabled:false,radius:.5,stretch:.7,
   detailStrength:1,detailTaps:2,detailSpace:0,detailSmokeCarve:.8,depthMode:1,depthScale:1};
  const render=(step,thicknessRadius)=>draw(step,{...cfg,thicknessRadius});
  await draw(0,{...cfg,acquisitionEnabled:true,thicknessRadius:.1});
  let step=0;
  for(const direction of [[1,0,0],[0,0,1],[0,1,0]]){setVelocity(direction);await render(++step,.1);}
  const before=(await owner.sample()).records;
  const below=await render(step,.49999);
  const delta=image=>below.reduce((n,x,i)=>n+Math.abs(x-image[i]),0);
  const contrast=delta(await draw(step,{...cfg,thicknessRadius:.49999,detailStrength:0}));
  assert.ok(contrast>1000,'the rolled material pattern must be visible');
  if(advance)await draw(++step,{...cfg,thicknessRadius:.5,detailStrength:0});
  const round=await render(step,.5),above=await render(step,.50001);
  const after=(await owner.sample()).records;
  assert.equal(after[3],1+step,'slot zero keeps aging without a new birth');
  if(!advance)assert.deepEqual(after,before,'held edits must leave the carrier unchanged');
  assert.ok(delta(above)<contrast*.01,`roll lost after crossing equality: ${delta(above)} of ${contrast}`);
  assert.ok(delta(round)<contrast*.01,`roll lost at equality: ${delta(round)} of ${contrast}`);
 },{width:80,height:80,state:[0,0,.4,3]}));
});
test('material detail crosses the old camera-axis switch without swapping width and thickness',async()=>{
 await checkRibbonDetail([.989,.991].map(z=>{
  const y=Math.sqrt(1-z*z);
  return [[0,y,z],[0,-2.5*z,2.5*y],[0,y,z]];
 }));
});

test('spark shutter changes the emission footprint without changing held material or smoke',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,owner})=>{
  seed(makeBirthRow({pos:[-.35,0,0],pitch:.12}));
  const s={shutterSteps:2,shutterWidths:6,flow:1,reactionEnabled:false,depthMode:1};
  await draw(0,s);await draw(1,s);await draw(2,s);
  const before=(await owner.sample()).records;
  const neutral=await draw(2,s),spark=await draw(2,{...s,shutterStyle:1});
  assert.notDeepEqual(spark,neutral,'spark treatment must change the production emission pixels');
  assert.deepEqual((await owner.sample()).records,before);
  for(const overrides of [{shutterCore:.7},{shutterHalo:.7},{shutterHead:0},{shutterTaper:.9}]){
   assert.notDeepEqual(await draw(2,{...s,shutterStyle:1,...overrides}),spark);
  }
  assert.deepEqual(await draw(2,s),neutral,'the neutral baseline is recoverable on the same held state');
  seed(makeBirthRow({pitch:.2,emission:[0,0,0]}));
  await draw(0,s);const smoke=await draw(1,s);
  assert.ok(smoke.some((v,i)=>i%4===3&&v>0));
  assert.deepEqual(await draw(1,{...s,shutterStyle:1}),smoke,'spark treatment does not modify smoke');
 },{width:64,height:32,velocity:[.16,0,0],transparent:true}));
});
test('spark appearance validates relative widths, envelope and profile selection',()=>{
 assert.equal(opticalParticleSettings().shutterStyle,0);
 for(const invalid of [{shutterStyle:2},{shutterCore:0},{shutterCore:2},{shutterHalo:2},{shutterHead:2},{shutterTaper:0},{shutterTaper:2}])assert.throws(()=>opticalParticleSettings(invalid),/spark shutter/);
});
test('a zero-travel shutter cap keeps both legs at current depth in front of opaque geometry',async()=>{
 const cam=perspectiveLookAt([0,0,2.5]),z=.3,clip=(cam.vp[10]*z+cam.vp[14])/(cam.vp[11]*z+cam.vp[15]),sceneDepth=clip*.5+.5;
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw})=>{
  seed(makeBirthRow({pos:[-.35,0,0],pitch:.08}));const cfg={shutterSteps:2,shutterWidths:0,flow:1,reactionEnabled:false,depthMode:1};
  await draw(0,cfg);await draw(1,cfg);const capped=await draw(2,cfg),plain=await draw(2,{...cfg,shutterSteps:0});
  assert.ok(plain.some((v,i)=>i%4!==3&&v>3),'current carrier really sits in front of the opaque plane');
  for(let i=0;i<capped.length;i++)assert.ok(Math.abs(capped[i]-plain[i])<=1,'collapsed history must not lose the rear leg to stale clip depth');
 },{width:64,height:32,velocity:[.16,0,.2],state:[1,1,0,3],sceneDepth}));
});

test('held gain edits apply equally to present and retained shutter observations',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw})=>{
  const row=makeBirthRow({pos:[-.35,0,0],pitch:.08}),cfg={shutterSteps:2,shutterWidths:3,flow:1,reactionEnabled:false,depthMode:1};
  seed(row);await draw(0,{...cfg,gain:.1});await draw(1,{...cfg,gain:.1});await draw(2,{...cfg,gain:.1});const edited=await draw(2,{...cfg,gain:1});
  seed(row);await draw(0,{...cfg,gain:1});await draw(1,{...cfg,gain:1});const consistent=await draw(2,{...cfg,gain:1});
  assert.deepEqual(edited,consistent,'current authored gain must not leave a stale gain gradient in retained light');
 },{width:64,height:32,velocity:[.16,0,0]}));
});

test('emission shutter follows retained motion while current extinction and paused history stay fixed',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,owner,width})=>{
  seed(makeBirthRow({pos:[-.35,0,0],pitch:.08}));
  const s={shutterSteps:2,shutterWidths:3,flow:1,reactionEnabled:false,depthMode:1};
  await draw(0,s);await draw(1,s);
  const trail=await draw(2,s), repeat=await draw(2,s);
  assert.deepEqual(trail,repeat);
  const plain=await draw(2,{...s,shutterSteps:0});
  let left=0,right=0;
  for(let i=0;i<trail.length;i+=4){
   const delta=trail[i]-plain[i];
   if(delta>0)left+=delta*(1-(i/4%width)/width);
   if(delta<0)right-=delta;
  }
  assert.ok(left>0 && right>0,'moving light redistributed across pixels');
  assert.equal(owner.read().shutter.active,false);
  assert.deepEqual(await draw(2,s),trail,'paused A/B retains the same trajectory');
  // Presentation alpha includes an emissive bloom term. Isolate extinction
  // with a non-emissive, non-reacting carrier before comparing images.
  seed(makeBirthRow({pitch:.2,emission:[0,0,0]}));
  await draw(0,s);const soot=await draw(1,s);
  assert.ok(soot.some((v,i)=>i%4===3&&v>0));
  assert.deepEqual(soot,await draw(1,{...s,shutterSteps:0}));
 },{width:64,height:32,velocity:[.16,0,0],transparent:true}));
});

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

test('trajectory emission retains its expected brightness under overdraw thinning',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw})=>{
  const rows=new Float32Array(1024*16);
  for(let i=0;i<1024;i++)rows.set(makeBirthRow({pos:[((i%32)/31-.5)*.5,(Math.floor(i/32)/31-.5)*.5,0],emission:[.0005,.00025,.0001],pitch:.4}),16*i);
  seed(rows);
  const settings={radius:.5,opacity:0,shutterSteps:2,shutterWidths:8,reactionEnabled:false,shutterFraction:1};
  await draw(0,settings);await draw(1,settings);
  const baseline=await draw(2,settings);
  const thinned=await draw(2,{...settings,overdrawTargetPx:12,overdrawMinKeep:.05,overdrawMaxTau:10});
  const total=x=>{let sum=0;for(let i=0;i<x.length;i+=4)sum+=x[i];return sum;};
  const ratio=total(thinned)/total(baseline);
  assert.ok(ratio>.75&&ratio<1.25,`trajectory emission should retain expected brightness, ratio=${ratio}`);
 },{width:64,height:64,capacity:1024,state:[1,1,0,3],velocity:[.05,.025,0]}));
});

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
   const uncarvedStats=ringStats(uncarved,width,height,0,7);
   const uncarvedMax=Math.max(...uncarvedStats.vals.map(v=>v.l));
   const baseMax=Math.max(...baseStats.vals.map(v=>v.l));
   const carvedMax=Math.max(...carvedStats.vals.map(v=>v.l));
   assert.ok(baseMax>15,`fixture baseline behind-flame should be visibly transmitted (mode=${depthMode}, baseMax=${baseMax.toFixed(1)})`);
   assert.ok(carvedMax>uncarvedMax+15,`carved foreground soot openings in Pass 2 must transmit brighter behind-flame light (mode=${depthMode}: carvedMax=${carvedMax.toFixed(1)} vs baseMax=${baseMax.toFixed(1)}, uncarvedMax=${uncarvedMax.toFixed(1)})`);
   assert.ok(carvedStats.std>uncarvedStats.std+6,`carved foreground soot must create visible backlit contrast in depthMode=${depthMode} (carvedStd=${carvedStats.std.toFixed(2)} vs uncarvedStd=${uncarvedStats.std.toFixed(2)})`);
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
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,width,height})=>{
  // Foreground uniform soot curtain (detailSmokeCarve = 0 so foreground center tau ≈ 2.9 -> exp(-2.9) ≈ 0.055)
  // Case A: dim buried carrier behind curtain -> collapses to exact 0-tap inside buried overlap core
  const dimRows=new Float32Array(48);
  dimRows.set(makeBirthRow({pos:[0,0,.45],emission:[0,0,0],interval:.9}),0);
  dimRows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.9}),16);
  dimRows.set(makeBirthRow({pos:[0,0,-.35],emission:[.9,.55,.25],interval:.3}),32);
  seed(dimRows);
  const cfg={depthMode:1,depthSlices:8,depthScale:1,radius:.6,opacity:1.0,gain:1.0,detailTaps:1,detailScale:1.8,detailCoreShift:.5,detailSmokeCarve:0};
  const dimSmooth=await draw(0,{...cfg,detailStrength:0,detailBurialFade:0});
  const dimNoFade=await draw(0,{...cfg,detailStrength:1,detailBurialFade:0});
  const dimFaded=await draw(0,{...cfg,detailStrength:1,detailBurialFade:1});
  const coreDiff=(a,b)=>{const cx=(width-1)/2,cy=(height-1)/2;let s=0;for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(Math.hypot(x-cx,y-cy)<=6){const i=(y*width+x)*4;s+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);}return s;};
  const dimDiffNoFade=coreDiff(dimNoFade,dimSmooth);
  const dimDiffFaded=coreDiff(dimFaded,dimSmooth);
  assert.ok(dimDiffNoFade>40,`un-faded dim carrier behind soot should still show detail variance in overlap core (diff=${dimDiffNoFade})`);
  assert.equal(dimDiffFaded,0,`burial fade must collapse dim buried carrier to exact 0-tap inside soot core (fadedDiff=${dimDiffFaded} vs noFadeDiff=${dimDiffNoFade})`);

  // Case B: bright HDR flame behind the EXACT SAME foreground soot curtain -> attenuated contrast >> 0.14 -> retains crisp detail!
  const hdrRows=new Float32Array(48);
  hdrRows.set(makeBirthRow({pos:[0,0,.45],emission:[0,0,0],interval:.9}),0);
  hdrRows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.9}),16);
  hdrRows.set(makeBirthRow({pos:[0,0,-.35],emission:[35,16,5],interval:.3}),32);
  seed(hdrRows);
  const hdrSmooth=await draw(0,{...cfg,detailStrength:0,detailBurialFade:0});
  const hdrNoFade=await draw(0,{...cfg,detailStrength:1,detailBurialFade:0});
  const hdrFaded=await draw(0,{...cfg,detailStrength:1,detailBurialFade:1});
  const hdrDiffNoFade=coreDiff(hdrNoFade,hdrSmooth);
  const hdrDiffFaded=coreDiff(hdrFaded,hdrSmooth);
  assert.ok(hdrDiffNoFade>200,`HDR flame behind soot shows crisp detail without fade (diff=${hdrDiffNoFade})`);
  assert.ok(hdrDiffFaded>=hdrDiffNoFade*.95,`attenuated-contrast burial fade must keep bright HDR flame crisp behind the same foreground smoke (fadedDiff=${hdrDiffFaded} vs noFadeDiff=${hdrDiffNoFade})`);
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
    assert.equal(owner.read().depthField.precomputed,false,'grid extinction needs raw foreground depth');
   const detailed=await withGpuErrorScopes(device,'grid assist + detail',()=>draw(0,{depthMode:1,depthSlices:8,depthScale:1,fillExtinction:.8,detailStrength:1,detailTaps:2,detailBurialFade:.5},{gridExtinction:field}));
   assert.equal(owner.read().gridAssist.effective,'current-single-grid-extinction');
   assert.equal(owner.read().detail.effective,'active');
   let diff=0;for(let i=0;i<smooth.length;i+=4)diff+=Math.abs(detailed[i]-smooth[i]);
   assert.ok(diff>150,`grid-assisted detail branch must visibly modulate output (diff=${diff})`);
  }finally{grid.destroy();}
 }));
});

test('material-locked default (detailSpace = 0) advects rigidly with moving carriers without wallpaper swimming',async()=>{
 assert.equal(opticalParticleSettings().detailSpace,0);
 assert.throws(()=>opticalParticleSettings({detailSpace:2}),/detailSpace/i);
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,setCamera})=>{
  seed(makeBirthRow({pos:[0,0,0],emission:[1.2,.45,.12]}));
  const cfg={radius:.55,detailStrength:1,detailSpace:0,detailTaps:1,detailScale:1.6,detailCoreShift:.5,reactionEnabled:false,birthsEnabled:false};
  const step0=await withGpuErrorScopes(device,'material-locked step 0',()=>draw(0,cfg));
  // Advance 1 step with diagonal velocity [0.22, 0.14, 0] and translate camera by the exact same delta:
  // a truly material-locked carrier must produce nearly identical pixels (no shower-door swimming)!
  setCamera([.22,.14,2.5],[.22,.14,0]);
  const step1=await withGpuErrorScopes(device,'material-locked step 1 tracked',()=>draw(1,cfg));
  let maxDiff=0,sumDiff=0;
  for(let i=0;i<step0.length;i+=4){
   const d=Math.abs(step1[i]-step0[i])+Math.abs(step1[i+1]-step0[i+1])+Math.abs(step1[i+2]-step0[i+2]);
   maxDiff=Math.max(maxDiff,d);sumDiff+=d;
  }
  assert.ok(maxDiff<=6&&sumDiff<350,`material-locked detail must ride rigidly with a moving carrier (maxDiff=${maxDiff}, sumDiff=${sumDiff})`);
 },{width:64,height:64,state:[0,0,0,3],velocity:[.22,.14,0]}));
});

test('legacy scattered smoke stays neutral and respects detailSmokeCarve; clean blue flame avoids thermal corruption',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw})=>{
  // Pure scattered neutral gray smoke (emission = 0, scattered = [1.2, 1.2, 1.2], no packet lighting)
  seed(makeBirthRow({pos:[0,0,0],emission:[0,0,0],scattered:[1.2,1.2,1.2]}));
  const base=await draw(0,{radius:.55,scatteredGain:1,detailStrength:0});
  const uncarved=await draw(0,{radius:.55,scatteredGain:1,detailStrength:1,detailTaps:1,detailCoreShift:1,detailSmokeCarve:0});
  assert.deepEqual(uncarved,base,'scattered smoke with detailSmokeCarve = 0 must not be modulated or tinted by flame detail');
  const carved=await draw(0,{radius:.55,scatteredGain:1,detailStrength:1,detailTaps:1,detailCoreShift:1,detailSmokeCarve:1});
  let maxChroma=0,diff=0;
  for(let i=0;i<carved.length;i+=4){
   maxChroma=Math.max(maxChroma,Math.abs(carved[i]-carved[i+2]));
   diff+=Math.abs(carved[i]-base[i]);
  }
  assert.ok(diff>400,'carved scattered smoke must modulate cleanly with detailSmokeCarve = 1');
  assert.ok(maxChroma<=2,`neutral scattered smoke must never be tinted red/yellow by detailCoreShift (max |R-B|=${maxChroma})`);

  // Clean blue reaction emission (B >> G > R): detailCoreShift = 1 must keep B strictly dominant (no magenta/olive shift)
  seed(makeBirthRow({pos:[0,0,0],emission:[.15,.45,1.4]}));
  const blue=await draw(0,{radius:.55,gain:.6,detailStrength:1,detailTaps:1,detailCoreShift:1,detailSmokeCarve:0});
  let invertedPixels=0;
  for(let i=0;i<blue.length;i+=4){
   if(blue[i+2]>25&&blue[i]>blue[i+2]-10)invertedPixels++;
  }
  assert.equal(invertedPixels,0,'blue clean-burn reaction flame must not be corrupted into magenta/olive by warm core shift');
 },{width:64,height:64,state:[0,0,0,3]}));
});

test('2-tap chord preserves mean emission on thick soot and matches Pass 2 at default depthScale = 0.25',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,width,height})=>{
  // Thick self-attenuating carrier across 8 distinct 3D positions: 2-tap must stay unbiased vs baseline (no +24% front-weighting bias!)
  let baseSum=0,twoTapSum=0;
  for(let k=0;k<8;k++){
   const rows=new Float32Array(16*16);
   const ox=((k&1)-.5)*.32,oy=(((k>>1)&1)-.5)*.32,oz=(((k>>2)&1)-.5)*.35;
   rows.set(makeBirthRow({pos:[ox,oy,oz],emission:[4.0,1.6,.4],interval:1.8}),k*16);
   seed(rows);
   const b=await draw(0,{depthMode:2,depthSlices:8,depthScale:1,radius:.45,opacity:1.4,gain:.5,detailStrength:0});
   const t2=await draw(0,{depthMode:2,depthSlices:8,depthScale:1,radius:.45,opacity:1.4,gain:.5,detailStrength:1,detailTaps:2,detailCoreShift:0,detailSmokeCarve:1});
   for(let i=0;i<b.length;i+=4){
    baseSum+=.2126*b[i]+.7152*b[i+1]+.0722*b[i+2];
    twoTapSum+=.2126*t2[i]+.7152*t2[i+1]+.0722*t2[i+2];
   }
  }
  const bias=(twoTapSum-baseSum)/Math.max(1,baseSum);
  assert.ok(Math.abs(bias)<.08,`2-tap thick-soot emission must stay unbiased relative to baseline (bias=${(bias*100).toFixed(2)}%)`);

  // Pass 2 carving at real default depthScale = 0.25 on a 6 px radius carrier (radiusPx*0.25 = 1.5 px -> previously uncarved in Pass 2!)
  const rows=new Float32Array(32);
  rows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.9}),0);
  rows.set(makeBirthRow({pos:[0,0,-.35],emission:[4.0,1.8,.5],interval:.4}),16);
  seed(rows);
  const cfg={depthMode:1,depthSlices:8,depthScale:.25,radius:.24,opacity:1.0,gain:.7};
  const smooth=await draw(0,{...cfg,detailStrength:0});
  const uncarved=await draw(0,{...cfg,detailStrength:1,detailTaps:2,detailSmokeCarve:0,detailCoreShift:0});
  const carved=await draw(0,{...cfg,detailStrength:1,detailTaps:2,detailSmokeCarve:1,detailCoreShift:0});
  const uMax=Math.max(...ringStats(uncarved,width,height,0,8).vals.map(v=>v.l));
  const cMax=Math.max(...ringStats(carved,width,height,0,8).vals.map(v=>v.l));
  const smoothMax=Math.max(...ringStats(smooth,width,height,0,8).vals.map(v=>v.l));
  assert.ok(cMax>smoothMax+6,`carved openings must exceed smooth transmission (carved=${cMax}, smooth=${smoothMax})`);
  assert.ok(cMax>uMax+2,`Pass 2 at default depthScale = 0.25 must still carve backlit openings on ~6px carriers (carvedMax=${cMax.toFixed(1)} vs uncarvedMax=${uMax.toFixed(1)})`);
 },{width:64,height:64,state:[0,0,1.5,3]}));
});

test('partial detailBurialFade = 0.7 truly demotes buried dim carriers and stretched tongues keep detail',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,width,height})=>{
  const dimRows=new Float32Array(48);
  dimRows.set(makeBirthRow({pos:[0,0,.45],emission:[0,0,0],interval:.9}),0);
  dimRows.set(makeBirthRow({pos:[0,0,.35],emission:[0,0,0],interval:.9}),16);
  dimRows.set(makeBirthRow({pos:[0,0,-.35],emission:[.6,.35,.15],interval:.25}),32);
  seed(dimRows);
  const cfg={depthMode:1,depthSlices:8,depthScale:1,radius:.6,opacity:1.0,gain:1.0,detailTaps:1,detailScale:1.8,detailCoreShift:.5,detailSmokeCarve:0};
  const smooth=await draw(0,{...cfg,detailStrength:0,detailBurialFade:0});
  const noFade=await draw(0,{...cfg,detailStrength:1,detailBurialFade:0});
  const partial=await draw(0,{...cfg,detailStrength:1,detailBurialFade:.7});
  const diff=(a,b)=>{let s=0;for(let i=0;i<a.length;i+=4)s+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);return s;};
  const centerDiff=(a,b,maxR)=>{const cx=(width-1)/2,cy=(height-1)/2;let s=0;for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(Math.hypot(x-cx,y-cy)<=maxR){const i=(y*width+x)*4;s+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);}return s;};
  const dNoCore=centerDiff(noFade,smooth,10),dPartCore=centerDiff(partial,smooth,10);
  assert.ok(dNoCore>200,`expected un-faded dim detail diff in buried center (got ${dNoCore})`);
  assert.equal(dPartCore,0,`partial detailBurialFade = 0.7 must hit exact 0-tap collapse inside buried soot core (got ${dPartCore} vs noFade=${dNoCore})`);

  // Stretched flame tongue (minor < 3.5 px, major ~ 18 px, geometric mean > 7 px) must still receive visible detail
  seed(makeBirthRow({pos:[0,0,0],emission:[1.5,.6,.15],interval:1.0}));
  const tongueSmooth=await draw(0,{radius:.08,stretch:6,detailStrength:0});
  const tongueDet=await draw(0,{radius:.08,stretch:6,detailStrength:1,detailTaps:0,detailScale:1.8,detailCoreShift:.6,detailSmokeCarve:0});
  const tDiff=diff(tongueDet,tongueSmooth);
  assert.ok(tDiff>120,`elongated flame tongue with minor < 3.5 px must still receive detail (diff=${tDiff})`);
 },{width:64,height:64,state:[0,0,.8,3]}));
});

test('Play-2 volumetric detail works in WebGPU zero-to-one clip depth and under maxFootprint clamping',async()=>{
 // Build a true WebGPU [0,1] perspective matrix matching volume-core.js
 function perspectiveZeroToOne(eye){
  const {vp}=perspectiveLookAt(eye);
  // Remap OpenGL [-1,1] z row (row 2) to WebGPU [0,1]: z' = 0.5*z + 0.5*w
  const m=vp.slice();
  for(let c=0;c<4;c++)m[c*4+2]=.5*vp[c*4+2]+.5*vp[c*4+3];
  return {vp:m,inverse:invert4x4(m)};
 }
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,setViewProj,width,height})=>{
  const cam01=perspectiveZeroToOne([0,0,2.5]);
  setViewProj(cam01.vp,cam01.inverse);
  seed(makeBirthRow({pos:[0,0,0],emission:[1.5,.6,.15],interval:1.0}));
  const smooth=await withGpuErrorScopes(device,'z01 smooth',()=>draw(0,{depthMode:1,depthSlices:8,depthScale:.25,radius:.7,maxFootprint:40,detailStrength:0}));
  const det0=await withGpuErrorScopes(device,'z01 detailSpace=0',()=>draw(0,{depthMode:1,depthSlices:8,depthScale:.25,radius:.7,maxFootprint:40,detailStrength:1,detailSpace:0,detailTaps:0,detailScale:1.6,detailCoreShift:.6}));
  const det1=await withGpuErrorScopes(device,'z01 detailSpace=1',()=>draw(0,{depthMode:1,depthSlices:8,depthScale:.25,radius:.7,maxFootprint:40,detailStrength:1,detailSpace:1,detailTaps:0,detailScale:1.6,detailCoreShift:.6}));
  const sRing=ringStats(smooth,width,height,3,10),d0Ring=ringStats(det0,width,height,3,10),d1Ring=ringStats(det1,width,height,3,10);
  assert.ok(d0Ring.std>sRing.std+6,`material-locked detail under maxFootprint + zero-to-one depth must retain crisp variance (${d0Ring.std.toFixed(2)} vs ${sRing.std.toFixed(2)})`);
  assert.ok(d1Ring.std>sRing.std+6,`world-coherent detail under maxFootprint + zero-to-one depth must retain crisp variance (${d1Ring.std.toFixed(2)} vs ${sRing.std.toFixed(2)})`);
 },{width:64,height:64,state:[0,0,.4,3],depthZeroToOne:true}));
});

test('heat curves drive thickness and scale independently on a held shutter, including heat above one',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,setCamera,owner})=>{
  seed(makeBirthRow({pitch:.45}));
  const cfg={radius:.6,stretch:1,thicknessRadius:.125,pixelFloor:0,reactionEnabled:false,opacity:0,shutterSteps:2};
  setCamera([2.5,0,0]);
  const thin=await draw(0,cfg),before=await owner.sample();
  assert.equal(before.records[21],1.5);
  const peak=[[0,1],[.75,2],[1,1]],coverage={basis:'heat',heatMax:2};
  const thick=await draw(0,{...cfg,coverage:{...coverage,thickness:peak}});
  assert.notDeepEqual(thick,thin);
  assert.deepEqual(thick,await draw(0,{...cfg,thicknessRadius:.25}));
  assert.deepEqual(thin,await draw(0,{...cfg,coverage:{...coverage,heatMax:1,thickness:peak}}),'above the axis end the final knot applies');
  const spread=await draw(0,{...cfg,coverage:{...coverage,scale:peak}});
  assert.notDeepEqual(spread,thick);
  assert.deepEqual(spread,await draw(0,{...cfg,particleScale:2}));
  assert.deepEqual((await owner.sample()).records,before.records);
 },{width:96,height:96,state:[1,1.5,.2,3],transparent:true}));
});

test('a thickness curve alone carries the same orientation as a thin ribbon through a turn',async()=>{
 await withKaminosGpu(async({device})=>detailFixture(device,async({seed,draw,setVelocity,owner})=>{
  const cfg={flow:0,flowAlignment:1,reactionEnabled:false,radius:.5,stretch:.7,detailStrength:0,opacity:0};
  const directions=[.989,.991].map(z=>[0,Math.sqrt(1-z*z),z]);
  directions.push([1,0,0],[0,0,1],[0,1,0]);
  async function render(curved){
   setVelocity([0,0,0]);seed(makeBirthRow({pitch:.35}));
   const settings=curved?{...cfg,thicknessRadius:.5,coverage:{basis:'heat',thickness:[[0,1],[1,.2]]}}:{...cfg,thicknessRadius:.1};
   await draw(0,settings);const frames=[];
   for(const direction of directions){
    setVelocity(direction);const step=frames.length+1;
    const image=await draw(step,{...settings,acquisitionEnabled:false});
    assert.equal((await owner.sample()).records[3],step+1);
    assert.ok(image.some((x,i)=>i%4===0&&x>0));
    frames.push(image);
   }
   return frames;
  }
  const authored=await render(false),curved=await render(true);
  for(const i of [1,4]){
   const delta=curved[i].reduce((v,x,j)=>v+Math.abs(x-authored[i][j]),0);
   assert.equal(delta,0,'curve-only ribbon rotated at step '+(i+1));
  }
 },{width:80,height:80,state:[1,1,0,3],transparent:true}));
});
