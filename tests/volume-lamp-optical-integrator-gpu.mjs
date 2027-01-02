// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';
import {createOpticalParticles,opticalParticleSettings} from '../src/volume-optical-particles.mjs';
import {createLampIntegrator,lampSkyAxes} from '../src/volume-lamp.mjs';
import {createParticleTiming} from '../src/volume-particle-timing.mjs';

function makeOrthographicMatrix({left=-1,right=1,bottom=-1,top=1,near=-2,far=2}={},eye=[0,0,0],forward=[0,0,-1],up=[0,1,0]){
 const norm=v=>{const l=Math.hypot(...v);return v.map(x=>x/l);};
 const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const f=norm(forward),r=norm(cross(f,up)),u=cross(r,f);
 // View: x_cam = dot(r, p - eye), y_cam = dot(u, p - eye), z_cam = -dot(f, p - eye)
 const tx=-(r[0]*eye[0]+r[1]*eye[1]+r[2]*eye[2]);
 const ty=-(u[0]*eye[0]+u[1]*eye[1]+u[2]*eye[2]);
 const tz=f[0]*eye[0]+f[1]*eye[1]+f[2]*eye[2];
 const sx=2/(right-left),sy=2/(top-bottom),sz=-2/(far-near);
 const ox=-(right+left)/(right-left),oy=-(top+bottom)/(top-bottom),oz=-(far+near)/(far-near);
 // Column-major mat4x4 for WGSL: clip = P * V * [p, 1]
 const vp=new Float32Array([
  sx*r[0], sy*u[0], -sz*f[0], 0,
  sx*r[1], sy*u[1], -sz*f[1], 0,
  sx*r[2], sy*u[2], -sz*f[2], 0,
  sx*tx+ox, sy*ty+oy, sz*tz+oz, 1,
 ]);
 // Invert 4x4 affine ortho matrix
 const inv=invertMat4(vp);
 return {vp,inverse:inv};
}

function invertMat4(m){
 const a=Array.from(m),inv=new Float64Array(16);
 inv[0]=a[5]*a[10]*a[15]-a[5]*a[11]*a[14]-a[9]*a[6]*a[15]+a[9]*a[7]*a[14]+a[13]*a[6]*a[11]-a[13]*a[7]*a[10];
 inv[4]=-a[4]*a[10]*a[15]+a[4]*a[11]*a[14]+a[8]*a[6]*a[15]-a[8]*a[7]*a[14]-a[12]*a[6]*a[11]+a[12]*a[7]*a[10];
 inv[8]=a[4]*a[9]*a[15]-a[4]*a[11]*a[13]-a[8]*a[5]*a[15]+a[8]*a[7]*a[13]+a[12]*a[5]*a[11]-a[12]*a[7]*a[9];
 inv[12]=-a[4]*a[9]*a[14]+a[4]*a[10]*a[13]+a[8]*a[5]*a[14]-a[8]*a[6]*a[13]-a[12]*a[5]*a[10]+a[12]*a[6]*a[9];
 inv[1]=-a[1]*a[10]*a[15]+a[1]*a[11]*a[14]+a[9]*a[2]*a[15]-a[9]*a[3]*a[14]-a[13]*a[2]*a[11]+a[13]*a[3]*a[10];
 inv[5]=a[0]*a[10]*a[15]-a[0]*a[11]*a[14]-a[8]*a[2]*a[15]+a[8]*a[3]*a[14]+a[12]*a[2]*a[11]-a[12]*a[3]*a[10];
 inv[9]=-a[0]*a[9]*a[15]+a[0]*a[11]*a[13]+a[8]*a[1]*a[15]-a[8]*a[3]*a[13]-a[12]*a[1]*a[11]+a[12]*a[3]*a[9];
 inv[13]=a[0]*a[9]*a[14]-a[0]*a[10]*a[13]-a[8]*a[1]*a[14]+a[8]*a[2]*a[13]+a[12]*a[1]*a[10]-a[12]*a[2]*a[9];
 inv[2]=a[1]*a[6]*a[15]-a[1]*a[7]*a[14]-a[5]*a[2]*a[15]+a[5]*a[3]*a[14]+a[13]*a[2]*a[7]-a[13]*a[3]*a[6];
 inv[6]=-a[0]*a[6]*a[15]+a[0]*a[7]*a[14]+a[4]*a[2]*a[15]-a[4]*a[3]*a[14]-a[12]*a[2]*a[7]+a[12]*a[3]*a[6];
 inv[10]=a[0]*a[5]*a[15]-a[0]*a[7]*a[13]-a[4]*a[1]*a[15]+a[4]*a[3]*a[13]+a[12]*a[1]*a[7]-a[12]*a[3]*a[5];
 inv[14]=-a[0]*a[5]*a[14]+a[0]*a[6]*a[13]+a[4]*a[1]*a[14]-a[4]*a[2]*a[13]-a[12]*a[1]*a[6]+a[12]*a[2]*a[5];
 inv[3]=-a[1]*a[6]*a[11]+a[1]*a[7]*a[10]+a[5]*a[2]*a[11]-a[5]*a[3]*a[10]-a[9]*a[2]*a[7]+a[9]*a[3]*a[6];
 inv[7]=a[0]*a[6]*a[11]-a[0]*a[7]*a[10]-a[4]*a[2]*a[11]+a[4]*a[3]*a[10]+a[8]*a[2]*a[7]-a[8]*a[3]*a[6];
 inv[11]=-a[0]*a[5]*a[11]+a[0]*a[7]*a[9]+a[4]*a[1]*a[11]-a[4]*a[3]*a[9]-a[8]*a[1]*a[7]+a[8]*a[3]*a[5];
 inv[15]=a[0]*a[5]*a[10]-a[0]*a[6]*a[9]-a[4]*a[1]*a[10]+a[4]*a[2]*a[9]+a[8]*a[1]*a[6]-a[8]*a[2]*a[5];
 const det=a[0]*inv[0]+a[1]*inv[4]+a[2]*inv[8]+a[3]*inv[12];
 return Float32Array.from(inv,v=>v/det);
}

function makePerspectiveMatrix({fovY=Math.PI/3,aspect=1,near=0.1,far=10}={},eye=[0,0,2.5],target=[0,0,0],up=[0,1,0]){
 const norm=v=>{const l=Math.hypot(...v);return v.map(x=>x/l);};
 const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const f=norm([target[0]-eye[0],target[1]-eye[1],target[2]-eye[2]]);
 const r=norm(cross(f,up)),u=cross(r,f);
 const tx=-(r[0]*eye[0]+r[1]*eye[1]+r[2]*eye[2]);
 const ty=-(u[0]*eye[0]+u[1]*eye[1]+u[2]*eye[2]);
 const tz=f[0]*eye[0]+f[1]*eye[1]+f[2]*eye[2];
 const t=1/Math.tan(fovY/2),nf=1/(near-far);
 // OpenGL [-1,1] clip depth (depthZeroToOne = false)
 const p00=t/aspect,p11=t,p22=(far+near)*nf,p23=2*far*near*nf;
 const V=[
  r[0],u[0],-f[0],0,
  r[1],u[1],-f[1],0,
  r[2],u[2],-f[2],0,
  tx,ty,tz,1,
 ];
 const P=[
  p00,0,0,0,
  0,p11,0,0,
  0,0,p22,-1,
  0,0,p23,0,
 ];
 const vp=new Float32Array(16);
 for(let col=0;col<4;col++)for(let row=0;row<4;row++){
  let s=0;for(let k=0;k<4;k++)s+=P[k*4+row]*V[col*4+k];
  vp[col*4+row]=s;
 }
 return {vp,inverse:invertMat4(vp)};
}

async function withOpticalHarness(device,run,{dims=[4,4,4],outputSize=32,capacity=512,material={density:1,extinction:1,albedo:0.5,smokeVisible:1,sharedIncidentEnabled:false}}={}){
 const owner=createOpticalParticles(device,{transparent:true,indexedQuads:true,fusedResolve:false});
 const cellCount=dims[0]*dims[1]*dims[2];
 const fine=device.createBuffer({size:cellCount*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const reactants=device.createTexture({size:dims,dimension:'3d',format:'rg32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 function setGrid(fn){
  const mat=new Float32Array(cellCount*16),ox=new Float32Array(cellCount*2);
  for(let z=0;z<dims[2];z++)for(let y=0;y<dims[1];y++)for(let x=0;x<dims[0];x++){
   const idx=x+dims[0]*(y+dims[1]*z);
   const pos=[-1+(x+0.5)*2/dims[0],-1+(y+0.5)*2/dims[0],-1+(z+0.5)*2/dims[0]];
   const {fuel=0,heat=0,soot=0,oxygen=1,vel=[0,0,0]}=fn(pos,[x,y,z]);
   mat.set([...vel,0],idx*16);
   mat.set([soot,heat,fuel,0],idx*16+4);
   ox.set([oxygen,0],idx*2);
  }
  device.queue.writeBuffer(fine,0,mat);
  device.queue.writeTexture({texture:reactants},ox,{bytesPerRow:dims[0]*8,rowsPerImage:dims[1]},dims);
 }
 setGrid(()=>({fuel:0,heat:0,soot:0,oxygen:1}));
 const births=device.createBuffer({size:capacity*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const uniform=device.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
 const sf=new Float32Array(60);sf.set(identity);sf.set([0,2/dims[0],2/dims[0],0],28);device.queue.writeBuffer(uniform,0,sf);
 const target=device.createTexture({size:[outputSize,outputSize],format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
 const depth=device.createTexture({size:[outputSize,outputSize],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
 const camera=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,1,0,0,0,1,0]);

 // Direct particle upload helper so controlled physical populations can be seeded deterministically
 // without camera-dependent birth clipping.
 function seedBirthRows(list){
  const rows=new Float32Array(capacity*16);
  list.forEach((item,i)=>{
   const {pos=[0,0,0],emission=[0,0,0],thickness=0.1,pitch=0.1}=item;
   // births[4*i+0] = q (total RGB, tau), births[4*i+1] = anchor(x,y,z,1),
   // births[4*i+2] = support(t0, t1, 1, pitch), births[4*i+3] = (intrinsic.rgb, followed)
   rows.set([emission[0],emission[1],emission[2],1, pos[0],pos[1],pos[2],1, 0,thickness,1,pitch, emission[0],emission[1],emission[2],0],i*16);
  });
  device.queue.writeBuffer(births,0,rows);
  owner.reset();
 }

 let cam=makePerspectiveMatrix({},[0,0,2.4],[0,0,0]);
 const source={buffer:births,uniform,width:capacity,height:1,samples:capacity,pixels:capacity,outputWidth:outputSize,outputHeight:outputSize,step:0,backtrace:0,reactionStepScale:1,viewProj:cam.vp};

 async function draw(step,settings={},cameraOverride=null,materialOverride=null){
  if(cameraOverride)cam=cameraOverride;
  source.step=step;source.viewProj=cam.vp;
  let publish;
  const e=device.createCommandEncoder();
  const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});dp.end();
  await withGpuErrorScopes(device,'lamp optical particles encode',async()=>{
   owner.encode(e,{
    view:target.createView(),format:'rgba16float',source,fine,reactants,dims,
    invViewProj:cam.inverse,depthZeroToOne:false,
    settings:{
     enabled:true,acquisitionMode:1,capacity,acquisitionSamples:capacity,refresh:0,
     depthMode:1,depthSlices:16,depthScale:1,
     reactionEnabled:false,transportEnabled:false,exchangeEnabled:false,groupingEnabled:false,stateLife:0,
     lampEnabled:true,lampGridWidth:32,lampTransport:1,lampSubdivision:2,lampBlocksPerLevel:1,lampOrders:1,
     ...settings,
    },
    cameraValues:camera,depth,identity:'lamp-fixture',
    material:{...material,...materialOverride},
    materialTransform:{scale:1,translate:[0,0,0]},
    afterMaterialSubmit:fn=>{publish=fn;},
   });
   device.queue.submit([e.finish()]);
   publish?.();
  });
  await device.queue.onSubmittedWorkDone();
 }

 // Read linear float16 rendered pixels back as Float32 RGBA [outputSize * outputSize * 4]
 function decodeF16(u16){
  const s=(u16&0x8000)>>15,e=(u16&0x7c00)>>10,f=u16&0x03ff;
  if(e===0)return (s?-1:1)*2**-14*(f/1024);
  if(e===31)return f?NaN:(s?-Infinity:Infinity);
  return (s?-1:1)*2**(e-15)*(1+f/1024);
 }
 async function readPixels(){
  const bytesPerRow=Math.ceil(outputSize*8/256)*256;
  const buf=device.createBuffer({size:bytesPerRow*outputSize,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{
   const e=device.createCommandEncoder();
   e.copyTextureToBuffer({texture:target},{buffer:buf,bytesPerRow},[outputSize,outputSize]);
   device.queue.submit([e.finish()]);
   await buf.mapAsync(GPUMapMode.READ);
   const raw=new Uint16Array(buf.getMappedRange());
   const out=new Float32Array(outputSize*outputSize*4);
   const stride=bytesPerRow/2;
   for(let y=0;y<outputSize;y++)for(let x=0;x<outputSize;x++)for(let c=0;c<4;c++){
    out[(y*outputSize+x)*4+c]=decodeF16(raw[y*stride+x*4+c]);
   }
   return out;
  }finally{buf.unmap();buf.destroy();}
 }

 try{
  await run({owner,setGrid,seedBirthRows,draw,readPixels});
 }finally{
  owner.dispose();births.destroy();uniform.destroy();fine.destroy();reactants.destroy();target.destroy();depth.destroy();
 }
}

test('sky axes cover 4π steradians with antipodal icosahedral and subdivided geodesic weights',()=>{
 const ico=lampSkyAxes(1);
 assert.equal(ico.axes.length,6,'subdivision 1 uses six antipodal icosahedral vertex axes');
 assert.equal(ico.directions,12);
 const sum1=ico.axes.reduce((s,a)=>s+2*a.solidAngle,0);
 assert.ok(Math.abs(sum1-4*Math.PI)<1e-6,`12-direction weights sum to 4π (got ${sum1})`);
 for(const a of ico.axes){
  assert.ok(Math.abs(a.solidAngle-Math.PI/3)<1e-6,'12 icosahedral directions are equally weighted');
  assert.ok(Math.abs(Math.hypot(...a.d)-1)<1e-6);
  assert.ok(Math.abs(Math.hypot(...a.u)-1)<1e-6);
  assert.ok(Math.abs(Math.hypot(...a.v)-1)<1e-6);
 }
 const sub2=lampSkyAxes(2);
 assert.equal(sub2.axes.length,21,'subdivision 2 uses 21 antipodal geodesic axes (42 directions)');
 const sum2=sub2.axes.reduce((s,a)=>s+2*a.solidAngle,0);
 assert.ok(Math.abs(sum2-4*Math.PI)<1e-5,`42-direction Voronoi weights sum to 4π (got ${sum2})`);
 assert.ok(sub2.axes.every(a=>a.solidAngle>0));
});

test('single-slab energy test and 3D distributed transport close energy accounting to float32 precision',async()=>{
 await withKaminosGpu(async({device})=>{
  const lamp=createLampIntegrator(device);
  try{
   // Exact single-slab test (§7): unit intrinsic emission E=1, unit optical depth tau=1, albedo=0.5, Lin=0
   const slab=await lamp.evaluateSingleSlabTest({emission:[1,1,1],tau:1.0,albedo:0.5});
   assert.ok(Math.abs(slab.escaped[0]-0.63212056)<2e-5,`direct escape ${slab.escaped[0]} must match 1 - e^-1 = 0.632121`);
   assert.ok(Math.abs(slab.scattered[0]-0.18393972)<2e-5,`available for scattering ${slab.scattered[0]} must match 0.183940`);
   assert.ok(Math.abs(slab.absorbed[0]-0.18393972)<2e-5,`absorbed ${slab.absorbed[0]} must match 0.183940`);
   assert.ok(Math.abs(slab.escaped[0]+slab.scattered[0]+slab.absorbed[0]-1.0)<1e-6,'slab destinations must sum to 1');

   // Analytic small-tau optically thin limit (§2): lim_{tau->0} Lbar = Lin + 0.5 * E
   const thin=await lamp.evaluateSingleSlabTest({emission:[2,4,6],tau:1e-7,albedo:0.5,incoming:[10,20,30]});
   assert.ok(Math.abs(thin.meanRadiance[0]-11.0)<1e-4,`thin limit R: ${thin.meanRadiance[0]} vs 11`);
   assert.ok(Math.abs(thin.meanRadiance[1]-22.0)<1e-4,`thin limit G: ${thin.meanRadiance[1]} vs 22`);
   assert.ok(Math.abs(thin.meanRadiance[2]-33.0)<1e-4,`thin limit B: ${thin.meanRadiance[2]} vs 33`);

   // Full 3D distributed transport energy closure across both straight and widening modes!
   for(const mode of [0,1]){
    const report=await lamp.evaluateSyntheticAccounting({
     gridWidth:32,transport:mode,subdivision:1,albedo:0.5,
     participants:[
      {pos:[-0.35,-0.1,0.05],Q:[3.0,1.5,0.4],M:0.15,radius:0.12},
      {pos:[0.1,0.15,-0.08],Q:[0.0,0.0,0.0],M:0.85,radius:0.18},
      {pos:[0.3,-0.2,0.2],Q:[0.2,0.8,2.5],M:0.02,radius:0.04}, // sub-texel!
     ],
    });
    for(let c=0;c<3;c++){
     const gen=report.generated[c];
     const sum=report.escaped[c]+report.scattered[c]+report.absorbed[c];
     assert.ok(gen>0,'generated power must be positive');
     assert.ok(Math.abs(sum-gen)/gen<5e-5,`mode=${mode} channel=${c}: escaped(${report.escaped[c]}) + scattered(${report.scattered[c]}) + absorbed(${report.absorbed[c]}) = ${sum} vs generated ${gen}`);
    }
    assert.ok(Math.abs(report.scattered[0]-report.absorbed[0])<1e-4,'at albedo 0.5 scattered and absorbed power are equal');
   }
  }finally{lamp.dispose();}
 });
});

test('sub-texel and multi-texel footprints preserve Q_i and M_i across lighting resolutions',async()=>{
 await withKaminosGpu(async({device})=>{
  const lamp=createLampIntegrator(device);
  try{
   // 1. Sub-texel to multi-texel radius invariance (20x range: 0.008 up to 0.16) at each lighting grid resolution [16, 32, 64]
   const shellDirs=[[1,0.2,0.1],[0.6,0.7,-0.3],[-0.3,0.85,0.4],[0.2,-0.5,0.84]].map(v=>{const l=Math.hypot(...v);return v.map(x=>x/l);});
   const byGrid=new Map();
   for(const gridWidth of [16,32,64]){
    const radiusMeans=[];
    for(const emitterRadius of [0.005,0.025,0.10]){
     let shellSum=0;
     for(const dir of shellDirs){
      const res=await lamp.evaluateSyntheticAccounting({
       gridWidth,transport:1,subdivision:2,albedo:0.5,
       participants:[
        {pos:dir.map(x=>-0.95*x),Q:[4.0,2.0,1.0],M:0.0,radius:emitterRadius},
        {pos:dir.map(x=> 0.95*x),Q:[0,0,0],M:0.05,radius:0.08},
       ],
      });
      assert.ok(Math.abs(res.generated[0]-4*Math.PI*4.0)/(4*Math.PI*4.0)<1e-4,`Q_i conserved at grid=${gridWidth}, r=${emitterRadius}: got ${res.generated[0]} vs ${4*Math.PI*4.0}`);
      shellSum+=res.participantJ[1][0];
     }
     radiusMeans.push(shellSum/shellDirs.length);
    }
    const gridMean=radiusMeans.reduce((a,b)=>a+b,0)/radiusMeans.length;
    for(const j of radiusMeans){
     assert.ok(Math.abs(j-gridMean)/gridMean<0.11,`sub-texel vs multi-texel emitter J=${j} invariant at grid=${gridWidth} (mean ${gridMean})`);
    }
    byGrid.set(gridWidth,gridMean);
   }
   // 2. Resolution invariance across gridWidth 16, 32, and 64 in the far field (r = 1.9, >= 7.6 fine cells on all grids)
   const allMeans=[...byGrid.values()];
   const overallMean=allMeans.reduce((a,b)=>a+b,0)/allMeans.length;
   for(const [gw,val] of byGrid){
    assert.ok(Math.abs(val-overallMean)/overallMean<0.15,`far-field illumination J=${val} at gridWidth=${gw} stays consistent across resolutions (mean ${overallMean})`);
   }
  }finally{lamp.dispose();}
 });
});

test('kill experiment 1 (the invisible flame): off-frustum sootless emitter lights smoke invariantly to camera and vanishes immediately on extinguish',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw,readPixels})=>{
  // Sootless blue emitter at x = -0.65 (outside narrow camera looking at x = +0.45), cold smoke cloud at x = +0.45
  setGrid(p=>p[0]>0?{fuel:0,heat:0,soot:1.2,oxygen:1}:{fuel:0,heat:0,soot:0,oxygen:1});
  seedBirthRows([
   {pos:[-0.65,0,0],emission:[0.4,1.2,8.0],thickness:0.3,pitch:0.15}, // x=-0.65: soot=0 in grid -> M=0 sootless blue emitter!
   {pos:[0.45,0,0],emission:[0,0,0],thickness:0.3,pitch:0.2},          // x=+0.45: soot=1.2 in grid -> cold smoke receiver!
  ]);
  // Camera A looks strictly at the smoke cloud around x = +0.45 with narrow FOV — the emitter at x = -0.65 is completely outside the frustum!
  const camA=makePerspectiveMatrix({fovY:Math.PI/7,aspect:1,near:0.2,far:8},[0.45,0,1.6],[0.45,0,0],[0,1,0]);
  await draw(0,{birthsEnabled:true},camA);
  const jA=await owner.sampleLampIllumination();
  const pixelsA=await readPixels();
  assert.ok(jA.available,'LAMP illumination readback is available');
  assert.ok(jA.particles[1*4+2]>0.004,`smoke receiver receives blue illumination (${jA.particles[1*4+2]}) from off-frustum emitter`);
  const blueEnergyA=pixelsA.reduce((s,v,i)=>i%4===2?s+v:s,0);
  assert.ok(blueEnergyA>0.02,`camera image shows lit blue smoke (${blueEnergyA}) while flame is offscreen`);

  // Move/rotate Camera B to look from top-down at x = +0.45 (emitter at x = -0.65 still outside frustum!)
  const camB=makePerspectiveMatrix({fovY:Math.PI/7,aspect:1,near:0.2,far:8},[0.45,1.6,0],[0.45,0,0],[0,0,-1]);
  await draw(0,{birthsEnabled:false},camB);
  const jB=await owner.sampleLampIllumination();
  for(let c=0;c<3;c++){
   assert.ok(Math.abs(jB.particles[1*4+c]-jA.particles[1*4+c])<=1e-6,`camera movement must leave world-space incident illumination unchanged (ch ${c}: ${jA.particles[1*4+c]} vs ${jB.particles[1*4+c]})`);
  }

  // Now extinguish the offscreen blue emitter while keeping the exact same cold smoke particle!
  setGrid(p=>p[0]>0?{fuel:0,heat:0,soot:1.2,oxygen:1}:{fuel:0,heat:0,soot:0,oxygen:1});
  seedBirthRows([
   {pos:[0.45,0,0],emission:[0,0,0],thickness:0.3,pitch:0.2},
  ]);
  await draw(0,{birthsEnabled:true},camA);
  const pixelsDark=await readPixels();
  const blueEnergyDark=pixelsDark.reduce((s,v,i)=>i%4===2?s+v:s,0);
  assert.ok(blueEnergyDark<1e-5,`extinguishing the flame removes blue illumination immediately (got ${blueEnergyDark})`);
 }));
});

test('kill experiment 2 (the revolving moon): angular uniformity around emitter and geometric 1/4 inverse-square drop at 2r',async()=>{
 await withKaminosGpu(async({device})=>{
  const lamp=createLampIntegrator(device);
  try{
   const sampleOrbit=async(radius,transport,subdivision)=>{
    const values=[];
    for(let k=0;k<18;k++){
     const theta=(2*Math.PI*k)/18;
     const pos=[radius*Math.cos(theta),radius*Math.sin(theta),0.25*radius*Math.sin(2*theta)];
     const rActual=Math.hypot(...pos);
     const res=await lamp.evaluateSyntheticAccounting({
      gridWidth:32,transport,subdivision,albedo:0.5,
      participants:[
       {pos:[0,0,0],Q:[10,10,10],M:0,radius:0.05},
       {pos,Q:[0,0,0],M:1e-4,radius:0.05},
      ],
     });
     values.push(res.participantJ[1][0]*(rActual/radius)**2);
    }
    const mean=values.reduce((a,b)=>a+b,0)/values.length;
    const min=Math.min(...values),max=Math.max(...values);
    const std=Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/values.length);
    return {mean,min,max,cv:std/mean};
   };
   const straightFar=await sampleOrbit(0.9,0,1);
   const rNear=await sampleOrbit(0.45,1,2);
   const rFar=await sampleOrbit(0.90,1,2);
   assert.ok(rFar.min>0,'widening transport eliminates dead dark zones between sweep axes');
   assert.ok(rFar.cv<0.32,`revolving moon brightness stays approximately constant around orbit (cv=${rFar.cv}, min=${rFar.min}, max=${rFar.max})`);
   assert.ok(rFar.cv<straightFar.cv*0.35,`widening transport markedly improves angular coverage over straight control (${rFar.cv} vs ${straightFar.cv})`);
   const ratio=rFar.mean/rNear.mean;
   assert.ok(Math.abs(ratio-0.25)<0.045,`doubling radius in far field reduces illumination to ~1/4 geometrically (got ${ratio})`);
  }finally{lamp.dispose();}
 });
});

test('kill experiment 3 (the shutter): cold absorbing sheet of optical depth 1 reduces covered direct illumination to e^-1 without coarse leak',async()=>{
 await withKaminosGpu(async({device})=>{
  const lamp=createLampIntegrator(device);
  try{
   // Build a dense cold purely absorbing sheet (albedo = 0) at x = 0 between compact source at x = -0.5 and receiver at x = +0.5.
   // Sheet covers y,z in [-0.9, 0.9]^2 (area = 3.24) with total extinction measure M_sheet = tau_perp * area!
   const makeParticipants=(tauSheet)=>{
    const list=[
     {pos:[-0.5,0,0],Q:[12,12,12],M:0,radius:0.05},
     {pos:[0.5,0,0],Q:[0,0,0],M:1e-4,radius:0.05},
    ];
    if(tauSheet>0){
     const n=12,span=1.8,dx=span/n,cellArea=dx*dx;
     for(let iy=0;iy<n;iy++)for(let iz=0;iz<n;iz++){
      const y=-span/2+(iy+0.5)*dx,z=-span/2+(iz+0.5)*dx;
      list.push({pos:[0,y,z],Q:[0,0,0],M:tauSheet*cellArea,radius:dx*0.65});
     }
    }
    return list;
   };
   const open=await lamp.evaluateSyntheticAccounting({gridWidth:32,transport:1,subdivision:2,albedo:0,participants:makeParticipants(0)});
   const shut1=await lamp.evaluateSyntheticAccounting({gridWidth:32,transport:1,subdivision:2,albedo:0,participants:makeParticipants(1.0)});
   const shutOpaque=await lamp.evaluateSyntheticAccounting({gridWidth:32,transport:1,subdivision:2,albedo:0,participants:makeParticipants(18.0)});
   const ratio1=shut1.participantJ[1][0]/open.participantJ[1][0];
   const ratioOpaque=shutOpaque.participantJ[1][0]/open.participantJ[1][0];
   assert.ok(Math.abs(ratio1-Math.exp(-1))<0.04,`optical depth 1 shutter reduces direct illumination to ~e^-1 = 0.3679 (got ${ratio1})`);
   assert.ok(ratioOpaque<0.005,`opaque curtain prevents coarse light leakage (got ${ratioOpaque})`);
  }finally{lamp.dispose();}
 });
});

test('kill experiment 4 (the divided flame): splitting every particle into two coincident half-measure particles leaves lighting and rendered image unchanged',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw,readPixels})=>{
  setGrid(p=>p[0]<0?{fuel:0.5,heat:0.9,soot:0.2,oxygen:1}:{fuel:0,heat:0,soot:1.4,oxygen:1});
  const basePop=[
   {pos:[-0.35,-0.1,0.0],emission:[6,3,0.5],thickness:0.24,pitch:0.16},
   {pos:[-0.25,0.2,0.05],emission:[1,3,9],thickness:0.20,pitch:0.14},
   {pos:[0.25,0.0,-0.05],emission:[0,0,0],thickness:0.28,pitch:0.18},
   {pos:[0.35,0.25,0.05],emission:[0,0,0],thickness:0.22,pitch:0.18},
  ];
  const cam=makePerspectiveMatrix({fovY:Math.PI/3,aspect:1,near:0.2,far:8},[0,0,2.2],[0,0,0],[0,1,0]);
  seedBirthRows(basePop);
  await draw(0,{birthsEnabled:true},cam);
  const jSingle=await owner.sampleLampIllumination();
  const imgSingle=await readPixels();

  // Replace EVERY particle with TWO coincident particles carrying half thickness (half Q_i and half M_i)!
  const splitPop=basePop.flatMap(p=>[
   {...p,thickness:p.thickness*0.5},
   {...p,thickness:p.thickness*0.5},
  ]);
  seedBirthRows(splitPop);
  await draw(0,{birthsEnabled:true},cam);
  const jSplit=await owner.sampleLampIllumination();
  const imgSplit=await readPixels();

  for(let idx=0;idx<basePop.length;idx++){
   if(idx<2)continue; // check smoke receivers (and extinctive emitters)
   for(let c=0;c<3;c++){
    const a=jSingle.particles[idx*4+c],b=jSplit.particles[(2*idx)*4+c];
    assert.ok(Math.abs(a-b)<=Math.max(1e-5,Math.abs(a)*1e-4),`divided particle ${idx} ch ${c} incident illumination unchanged (${a} vs ${b})`);
   }
  }
  let maxPixelDiff=0;
  for(let i=0;i<imgSingle.length;i++)maxPixelDiff=Math.max(maxPixelDiff,Math.abs(imgSingle[i]-imgSplit[i]));
  assert.ok(maxPixelDiff<2e-3,`final rendered HDR image unchanged under divided flame (max pixel diff ${maxPixelDiff})`);
 }));
});

test('kill experiment 5 (the inheritance): surrendering stationary soot from particles to persistent smoke preserves optical measure, shadow, and lit brightness',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw,readPixels})=>{
  // Build a stationary cold soot cloud around x = 0.0 (between bright flame at x = -0.55 and shadow-probe smoke particle at x = +0.55).
  // Keep camera-dependent pixelFloor and maxFootprint out (§1) so billboards render their true physical world-space measure.
  setGrid(p=>{
   if(p[0]<-0.35)return {fuel:0.8,heat:1.2,soot:0.25,oxygen:1};
   if(Math.abs(p[0])<0.30&&Math.abs(p[1])<0.30&&Math.abs(p[2])<0.30)return {fuel:0,heat:0,soot:0.9,oxygen:1};
   if(p[0]>0.35)return {fuel:0.5,heat:0,soot:0.6,oxygen:1}; // unburned cold fuel > smokeHandoffFuel keeps probe as a particle!
   return {fuel:0,heat:0,soot:0,oxygen:1};
  });
  const pop=[
   // Slot 0: Steady thermal flame source at x = -0.55 (fuel = 0.8 > smokeHandoffFuel = 0.1 -> stays particle!)
   {pos:[-0.55,0,0],emission:[4.0,2.0,0.5],thickness:0.35,pitch:0.18},
   // Slot 1: Downstream cold shadow probe at x = +0.55 (fuel = 0.5 > smokeHandoffFuel = 0.1 -> stays particle!)
   {pos:[0.55,0,0],emission:[0,0,0],thickness:0.20,pitch:0.16},
  ];
  // Dense 4x4x4 stationary soot parcel centered on smokeGridWidth = 16 voxel centers (pitch = 2/16 = 0.125,
  // matching trilinear smoke kernel width sigma ~ 0.07) so spatial optical density sigma_t(x) is preserved across handoff!
  for(let ix=-2;ix<=1;ix++)for(let iy=-2;iy<=1;iy++)for(let iz=-2;iz<=1;iz++){
   pop.push({pos:[(ix+0.5)*0.125,(iy+0.5)*0.125,(iz+0.5)*0.125],emission:[0,0,0],thickness:0.06,pitch:0.072});
  }
  const cam=makePerspectiveMatrix({fovY:Math.PI/3,aspect:1,near:0.2,far:8},[0,0,2.2],[0,0,0],[0,1,0]);
  const common={
   smokeGridWidth:16,smokeHandoffAge:0.5,smokeHandoffHeat:0.5,smokeHandoffFuel:0.1,
   smokeHandoffGlow:0.005,smokeHandoffSteps:0,smokeHandoffSupport:0,
   smokeLife:1e9,cooling:1e9,radius:1,stretch:1,pixelFloor:0,maxFootprint:0,
  };
  seedBirthRows(pop);
  // Step 0 acquires; Step 1 settles particleIntrinsic(state, 0) with smokeHandoff = 0 so source emission is identical on Steps 1 & 2!
  await draw(0,{...common,birthsEnabled:true,smokeHandoff:0},cam);
  await draw(1,{...common,birthsEnabled:false,updateEnabled:true,smokeHandoff:0},cam);
  const findProbeSlot=records=>{
   for(let i=0;i<512;i++){if(records[i*24+3]>0&&records[i*24]>0.4)return i;}
   return -1;
  };
  const countCloudCarriers=records=>{
   let n=0;for(let i=0;i<512;i++){if(records[i*24+3]>0&&Math.abs(records[i*24])<0.35)n++;}
   return n;
  };
  const recordsBefore=(await owner.sample()).records;
  const probeSlotBefore=findProbeSlot(recordsBefore);
  assert.ok(probeSlotBefore>=0,'located downstream shadow probe carrier before handoff');
  assert.equal(countCloudCarriers(recordsBefore),64,'all 64 soot cloud carriers active before handoff');
  const jBefore=await owner.sampleLampIllumination();
  const pxBefore=await readPixels();
  const probeShadowBefore=jBefore.particles[probeSlotBefore*4+0];

  // Calculate total integrated lit cloud radiance over the central cloud region x,y in [-0.45, 0.45] (excluding flame at x = -0.55 and probe at x = +0.55)
  const cloudLuminance=px=>{
   let sum=0;
   for(let y=12;y<52;y++)for(let x=20;x<44;x++){
    const o=(y*64+x)*4;sum+=0.2126*px[o]+0.7152*px[o+1]+0.0722*px[o+2];
   }
   return sum;
  };
  const lumBefore=cloudLuminance(pxBefore);
  assert.ok(lumBefore>0.1,`particle soot cloud is illuminated before handoff (${lumBefore})`);

  // Step 2: advance with reactionEnabled=false, transportEnabled=false, smokeHandoff=1 -> cloud surrenders 100% to persistent smoke!
  await draw(2,{...common,birthsEnabled:false,updateEnabled:true,smokeHandoff:1},cam);
  const snap=await owner.smokeSnapshot();
  assert.ok(snap.soot>0,'stationary soot cloud surrendered to persistent smoke');
  const recordsAfter=(await owner.sample()).records;
  assert.equal(countCloudCarriers(recordsAfter),0,'surrendered cloud particles released all 64 carrier slots');
  const probeSlotAfter=findProbeSlot(recordsAfter);
  assert.equal(probeSlotAfter,probeSlotBefore,'downstream shadow probe remained in its carrier slot');

  const jAfter=await owner.sampleLampIllumination();
  const pxAfter=await readPixels();
  const probeShadowAfter=jAfter.particles[probeSlotAfter*4+0];
  const lumAfter=cloudLuminance(pxAfter);

  assert.ok(Math.abs(probeShadowAfter-probeShadowBefore)/probeShadowBefore<0.12,`downstream shadow remains continuous across particle->smoke inheritance (${probeShadowBefore} -> ${probeShadowAfter})`);
  assert.ok(Math.abs(lumAfter-lumBefore)/lumBefore<0.15,`apparent scattered brightness of stationary soot cloud remains continuous across inheritance (${lumBefore} -> ${lumAfter})`);
 },{outputSize:64}));
});

test('kill experiment 6 (the two-colored fold) and §4 extinction-profile scattering: facing surfaces acquire distinct flame colors and thick interior shields itself',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw,readPixels})=>{
  // Left flame (x = -0.65): clean sootless blue flame. Right flame (x = +0.65): hot sooty orange flame.
  // Center (x in [-0.24, +0.24]): thick cold smoke fold with left surface, thick interior core, right surface, plus curled upper lip at (-0.45, +0.45) over the blue flame!
  setGrid(p=>{
   if(p[0]<-0.5)return {fuel:0,heat:0,soot:0,oxygen:1};
   if(p[0]>0.5)return {fuel:0,heat:0.9,soot:0.4,oxygen:1};
   return {fuel:0,heat:0,soot:2.2,oxygen:1};
  });
  const pop=[
   // Slot 0: Blue sootless flame at (-0.65, -0.1, 0)
   {pos:[-0.65,-0.1,0],emission:[0.3,1.2,14.0],thickness:0.4,pitch:0.18},
   // Slot 1: Orange sooty flame at (+0.65, -0.1, 0)
   {pos:[0.65,-0.1,0],emission:[14.0,5.0,0.4],thickness:0.4,pitch:0.18},
   // Slot 2: Left-facing cold smoke surface at (-0.24, 0, 0)
   {pos:[-0.24,0,0],emission:[0,0,0],thickness:0.45,pitch:0.22},
   // Slot 3..5: Thick cold smoke interior layers at (-0.08, 0, 0), (0, 0, 0), (+0.08, 0, 0)
   {pos:[-0.08,0,0],emission:[0,0,0],thickness:0.65,pitch:0.22},
   {pos:[0.0,0,0],emission:[0,0,0],thickness:0.65,pitch:0.22},
   {pos:[0.08,0,0],emission:[0,0,0],thickness:0.65,pitch:0.22},
   // Slot 6: Right-facing cold smoke surface at (+0.24, 0, 0)
   {pos:[0.24,0,0],emission:[0,0,0],thickness:0.45,pitch:0.22},
   // Slot 7: Underside of ribbon curled directly over the blue flame at (-0.60, +0.35, 0)
   {pos:[-0.60,0.35,0],emission:[0,0,0],thickness:0.35,pitch:0.20},
  ];
  const cam=makePerspectiveMatrix({fovY:Math.PI/3,aspect:1,near:0.2,far:8},[0,0,2.3],[0,0,0],[0,1,0]);
  seedBirthRows(pop);
  await draw(0,{birthsEnabled:true,radius:1,stretch:1},cam,{extinction:2.5,albedo:0.6});
  const illum=await owner.sampleLampIllumination();

  const jOf=slot=>[illum.particles[slot*4],illum.particles[slot*4+1],illum.particles[slot*4+2]];
  const leftJ=jOf(2),midJ=jOf(4),rightJ=jOf(6),curlUndersideJ=jOf(7);

  assert.ok(leftJ[2]>leftJ[0]*2.5,`left smoke surface shines blue (${leftJ.join(', ')})`);
  assert.ok(rightJ[0]>rightJ[2]*2.5,`right smoke surface shines orange (${rightJ.join(', ')})`);
  const leftTot=leftJ[0]+leftJ[1]+leftJ[2],rightTot=rightJ[0]+rightJ[1]+rightJ[2],midTot=midJ[0]+midJ[1]+midJ[2];
  assert.ok(midTot<0.45*Math.min(leftTot,rightTot),`thick interior fold shields itself (mid=${midTot} vs left=${leftTot}, right=${rightTot})`);
  assert.ok(curlUndersideJ[2]>curlUndersideJ[0]*3.0&&curlUndersideJ[2]>0.05,`curled ribbon over blue flame lights up strongly blue (${curlUndersideJ.join(', ')})`);

  // §4 check: Scattered light belongs to the extinction profile, NOT the intrinsic emission profile!
  // Use a compact off-screen emitter (pitch=0.03) illuminating one broad centered cold smoke particle (pitch=0.30).
  const narrowCam=makePerspectiveMatrix({fovY:Math.PI/5,aspect:1,near:0.2,far:8},[0,0,1.8],[0,0,0],[0,1,0]);
  seedBirthRows([
   {pos:[-0.75,0,0],emission:[0.5,2.0,16.0],thickness:0.8,pitch:0.03},
   {pos:[0,0,0],emission:[0,0,0],thickness:0.35,pitch:0.28},
  ]);
  await draw(0,{birthsEnabled:true,radius:1,stretch:1,profileMode:1,emissionFalloff:1.0,emissionEdgeSoftness:0.1,extinctionFalloff:1.0,extinctionEdgeSoftness:0.3},narrowCam,{extinction:2.0,albedo:0.6});
  const pxProfileA=await readPixels();
  await draw(0,{birthsEnabled:false,radius:1,stretch:1,profileMode:1,emissionFalloff:4.0,emissionEdgeSoftness:0.9,extinctionFalloff:1.0,extinctionEdgeSoftness:0.3},narrowCam,{extinction:2.0,albedo:0.6});
  const pxProfileB=await readPixels();
  let maxSmokeProfileDiff=0;
  for(let i=0;i<pxProfileA.length;i++)maxSmokeProfileDiff=Math.max(maxSmokeProfileDiff,Math.abs(pxProfileA[i]-pxProfileB[i]));
  assert.ok(maxSmokeProfileDiff<2e-3,`changing intrinsic emission profile leaves cold smoke scattered footprint untouched (diff=${maxSmokeProfileDiff})`);
 }));
});

test('multi-stream physical nozzles, instant stream quench, and second-order scattering (§8)',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,draw})=>{
  // Uniform upward air flow so nozzle streams burn, rise, and illuminate the cold smoke ribbon
  setGrid(()=>({fuel:0,heat:0,soot:0,oxygen:1,vel:[0,0.4,0]}));
  const nozzleSpecs=(blueOn=true)=>[
   {streamId:1,enabled:blueOn,pos:[-0.55,-0.3,0],dir:[0,1,0],rx:0.08,rz:0.08,slab:0.05,birthsPerStep:12,speed:0.4,fuel:0.85,heat:0.75,soot:0,oxygen:1.0,sootYieldScale:0.005},
   {streamId:2,enabled:true,shape:'ribbon',pos:[0,-0.3,0],dir:[0,1,0],right:[1,0,0],rx:0.04,rz:0.25,slab:0.05,birthsPerStep:16,speed:0.35,fuel:0,heat:0,soot:1.6,oxygen:1.0,sootYieldScale:1.0},
   {streamId:3,enabled:true,pos:[0.55,-0.3,0],dir:[0,1,0],rx:0.08,rz:0.08,slab:0.05,birthsPerStep:12,speed:0.4,fuel:0.9,heat:0.85,soot:0.35,oxygen:0.9,sootYieldScale:2.0},
  ];
  owner.setNozzles(nozzleSpecs(true));
  const runCfg={
   acquisitionMode:2,emitterBirthsPerStep:0,birthsEnabled:true,updateEnabled:true,
   reactionEnabled:true,transportEnabled:true,carryVelocity:true,
   burnTime:2.0,cooling:18.0,sootYield:0.35,smokeLife:80,
   lampOrders:1,
  };
  for(let s=1;s<=4;s++)await draw(s,runCfg,null,{extinction:2.2,albedo:0.75});
  const jOrder1=await owner.sampleLampIllumination();
  const sample=(await owner.sample()).records;

  // Locate cold smoke ribbon carriers (fuel==0, heat==0, soot>0.5, active anchor.w>0)
  let blueOnRibbon1=0,redOnRibbon1=0,smokeCount=0;
  for(let i=0;i<512;i++){
   const o=i*24;
   if(sample[o+3]>0&&sample[o+20]===0&&sample[o+21]<0.05&&sample[o+22]>0.5){
    redOnRibbon1+=jOrder1.particles[i*4+0];
    blueOnRibbon1+=jOrder1.particles[i*4+2];
    smokeCount++;
   }
  }
  assert.ok(smokeCount>=20,`cold smoke ribbon populated (${smokeCount} active carriers)`);
  assert.ok(blueOnRibbon1>0.01,`clean premixed nozzle illuminates ribbon in blue (${blueOnRibbon1})`);
  assert.ok(redOnRibbon1>0.01,`sooty orange nozzle illuminates ribbon in red/orange (${redOnRibbon1})`);

  // §8: Second-order scattering on the same optical population strictly increases scattered illumination inside thick high-albedo smoke
  await draw(4,{...runCfg,birthsEnabled:false,updateEnabled:false,lampOrders:2},null,{extinction:2.2,albedo:0.85});
  const jOrder2=await owner.sampleLampIllumination();
  await draw(4,{...runCfg,birthsEnabled:false,updateEnabled:false,lampOrders:1},null,{extinction:2.2,albedo:0.85});
  const jOrder1SameAlbedo=await owner.sampleLampIllumination();
  let sum1=0,sum2=0;
  for(let i=0;i<512;i++){
   const o=i*24;
   if(sample[o+3]>0&&sample[o+20]===0&&sample[o+22]>0.5){
    sum1+=jOrder1SameAlbedo.particles[i*4]+jOrder1SameAlbedo.particles[i*4+1]+jOrder1SameAlbedo.particles[i*4+2];
    sum2+=jOrder2.particles[i*4]+jOrder2.particles[i*4+1]+jOrder2.particles[i*4+2];
   }
  }
  assert.ok(sum2>sum1*1.03,`second-order scattering (§8) adds multi-scattered illumination inside high-albedo smoke (${sum2} > ${sum1})`);

  // Instant blue quench: disable nozzle 1 + quenchStream(1) -> blue vanishes on the next step while smoke and orange remain!
  owner.setNozzles(nozzleSpecs(false));
  owner.quenchStream(1);
  await draw(5,{...runCfg,lampOrders:1},null,{extinction:2.2,albedo:0.75});
  const jQuenched=await owner.sampleLampIllumination();
  const sampleAfter=(await owner.sample()).records;
  let blueAfter=0,redAfter=0,smokeAfter=0;
  for(let i=0;i<512;i++){
   const o=i*24;
   if(sampleAfter[o+3]>0&&sampleAfter[o+20]===0&&sampleAfter[o+21]<0.05&&sampleAfter[o+22]>0.5){
    redAfter+=jQuenched.particles[i*4+0];
    blueAfter+=jQuenched.particles[i*4+2];
    smokeAfter++;
   }
  }
  assert.ok(smokeAfter>=smokeCount,`smoke ribbon keeps rising after blue flame quench (${smokeAfter} carriers)`);
  assert.ok(redAfter>0.01,`orange flame illumination remains (${redAfter})`);
  assert.ok(blueAfter<blueOnRibbon1*0.25,`blue flame contribution vanishes immediately upon stream 1 quench (${blueOnRibbon1} -> ${blueAfter})`);

  // Quench the remaining orange flame (stream 3) too -> all incident illumination drops to zero immediately while cold smoke ribbon persists!
  owner.setNozzles(nozzleSpecs(false).map(n=>n.streamId===3?{...n,enabled:false}:n));
  owner.quenchStream(3);
  await draw(6,{...runCfg,lampOrders:1},null,{extinction:2.2,albedo:0.75});
  const jAllDark=await owner.sampleLampIllumination();
  const sampleDark=(await owner.sample()).records;
  let totalLightDark=0,smokeDark=0;
  for(let i=0;i<512;i++){
   const o=i*24;
   if(sampleDark[o+3]>0&&sampleDark[o+20]===0&&sampleDark[o+22]>0.5){
    totalLightDark+=jAllDark.particles[i*4]+jAllDark.particles[i*4+1]+jAllDark.particles[i*4+2];
    smokeDark++;
   }
  }
  assert.ok(smokeDark>=smokeAfter,`cold smoke ribbon still persists after both flames quenched (${smokeDark} carriers)`);
  assert.ok(totalLightDark<1e-6,`all illumination vanishes to zero immediately when flames extinguish (got ${totalLightDark})`);
 }));
});

test('F1 regression: cool surrendered persistent smoke never fabricates blackbody glow while hot surrendered parcels retain pre-aggregation incandescence',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw,readPixels})=>{
  // 32 cool spent carriers (heat = 0.17 -> 572 K < 650 K blackbody gate, emission = 0, soot = 1.8)
  // surrender into the central persistent smoke cells (V = (2/16)^3 = 1.953e-3, so extensive sum(heat*vol)/V >> 1).
  setGrid(()=>({fuel:0,heat:0.17,soot:1.8,oxygen:1}));
  const coolPop=[];
  for(let i=0;i<32;i++){
   coolPop.push({pos:[(i%4-1.5)*0.02,((i>>2)%4-1.5)*0.02,((i>>4)-0.5)*0.02],emission:[0,0,0],thickness:0.35,pitch:0.22});
  }
  // Probe carrier at x = +0.45 kept alive by unburned cold fuel > smokeHandoffFuel
  setGrid(p=>p[0]>0.3?{fuel:0.5,heat:0,soot:0.8,oxygen:1}:{fuel:0,heat:0.17,soot:1.8,oxygen:1});
  coolPop.push({pos:[0.45,0,0],emission:[0,0,0],thickness:0.20,pitch:0.16});
  const cam=makePerspectiveMatrix({fovY:Math.PI/3,aspect:1,near:0.2,far:8},[0,0,2.2],[0,0,0],[0,1,0]);
  const cfg={
   smokeGridWidth:16,smokeHandoffAge:0,smokeHandoffHeat:0.30,smokeHandoffFuel:0.05,
   smokeHandoffGlow:0.01,smokeHandoffSteps:0,smokeHandoffSupport:0,
   smokeLife:1e9,cooling:1e9,radius:1,stretch:1,pixelFloor:0,maxFootprint:0,
  };
  seedBirthRows(coolPop);
  await draw(0,{...cfg,birthsEnabled:true,smokeHandoff:0},cam,{albedo:0.7,kelvinPerHeat:1600,thermalGain:2.0});
  await draw(1,{...cfg,birthsEnabled:false,updateEnabled:true,smokeHandoff:1},cam,{albedo:0.7,kelvinPerHeat:1600,thermalGain:2.0});
  const snapCool=await owner.smokeSnapshot();
  assert.ok(snapCool.soot>0&&snapCool.heat>0,'cool carriers surrendered soot and heat moments into persistent smoke');
  const illumCool=await owner.sampleLampIllumination();
  const pxCool=await readPixels();
  const maxPxCool=pxCool.reduce((m,v,i)=>i%4<3?Math.max(m,v):m,0);
  const maxJCool=illumCool.particles.reduce((m,v,i)=>i%4<3?Math.max(m,v):m,0);
  assert.ok(maxJCool<1e-6,`cool surrendered smoke (<650 K) must emit zero thermal light regardless of voxel aggregation (got J=${maxJCool})`);
  assert.ok(maxPxCool<1e-5,`cool surrendered smoke without external light source must render completely dark (got pixel=${maxPxCool})`);

  // Conversely, 1 hot glowing soot carrier (heat = 0.90 -> 1740 K) surrendering alongside 20 cold soot carriers (heat = 0)
  // into the same voxel must NOT lose its thermal light source to temperature averaging (§1)!
  setGrid(p=>{
   if(p[0]<-0.2)return {fuel:0,heat:0.90,soot:0.7,oxygen:1};
   if(p[0]>0.3)return {fuel:0.5,heat:0,soot:0.8,oxygen:1};
   return {fuel:0,heat:0,soot:2.0,oxygen:1};
  });
  const mixedPop=[{pos:[-0.30,0,0],emission:[2,1,0.2],thickness:0.30,pitch:0.20}];
  for(let i=0;i<20;i++)mixedPop.push({pos:[-0.30+(i%2)*0.01,0,0],emission:[0,0,0],thickness:0.30,pitch:0.20});
  mixedPop.push({pos:[0.45,0,0],emission:[0,0,0],thickness:0.20,pitch:0.16});
  // Place cold carriers at x = 0? Wait: setGrid samples at carrier pos! Put hot carrier at (-0.30,0,0) and cold carriers at (-0.18,0,0) within same coarse smokeGridWidth=4 cell [-1,0]!
  seedBirthRows([
   {pos:[-0.30,0,0],emission:[2,1,0.2],thickness:0.30,pitch:0.20},
   ...Array.from({length:16},()=>({pos:[-0.15,0,0],emission:[0,0,0],thickness:0.30,pitch:0.20})),
   {pos:[0.45,0,0],emission:[0,0,0],thickness:0.20,pitch:0.16},
  ]);
  const hotCfg={...cfg,smokeGridWidth:4,smokeHandoffHeat:2.0,smokeHandoffGlow:100.0};
  await draw(0,{...hotCfg,birthsEnabled:true,smokeHandoff:0},cam,{albedo:0.5,kelvinPerHeat:1600,thermalGain:2.0});
  await draw(1,{...hotCfg,birthsEnabled:false,updateEnabled:true,smokeHandoff:1},cam,{albedo:0.5,kelvinPerHeat:1600,thermalGain:2.0});
  const illumMixed=await owner.sampleLampIllumination();
  const recordsMixed=(await owner.sample()).records;
  let probeSlot=-1;for(let i=0;i<512;i++){if(recordsMixed[i*24+3]>0&&recordsMixed[i*24]>0.3)probeSlot=i;}
  assert.ok(probeSlot>=0,'probe carrier remains active');
  assert.ok(illumMixed.particles[probeSlot*4]>1e-4,`hot surrendered parcel continues illuminating receiver despite 16x cold soot in same smoke cell (got ${illumMixed.particles[probeSlot*4]})`);
 }));
});

test('F2 & F3 & F7.3 regression: shutter spark trails + overdraw thinning compose cleanly with LAMP, and recycled nozzle slots do not leak sootYieldScale or streamId',async()=>{
 await withKaminosGpu(async({device})=>withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw})=>{
  // F7.3: strict streamId validation
  assert.throws(()=>owner.setNozzles([{streamId:0,pos:[0,0,0]}]),/streamId/i);
  assert.throws(()=>owner.setNozzles([{streamId:-3,pos:[0,0,0]}]),/streamId/i);

  // F2: LAMP + shutter trails + overdraw thinning must encode and submit with zero WebGPU bind-group validation errors
  setGrid(()=>({fuel:0.6,heat:0.9,soot:0.5,oxygen:1,vel:[0,0.3,0]}));
  seedBirthRows([
   {pos:[-0.3,0,0],emission:[6,3,1],thickness:0.25,pitch:0.16},
   {pos:[0.3,0,0],emission:[0,0,0],thickness:0.25,pitch:0.18},
  ]);
  const shutterCfg={
   birthsEnabled:true,updateEnabled:true,transportEnabled:true,
   shutterSteps:1.5,shutterFraction:0.5,overdrawTargetPx:4,overdrawThinStrength:0.8,
  };
  await draw(0,shutterCfg);
  await draw(1,{...shutterCfg,birthsEnabled:false});

  // F3: Nozzle slot retirement via maxAge must not poison subsequent non-nozzle carriers born into the same slots
  owner.reset();
  setGrid(()=>({fuel:0.8,heat:0.9,soot:0,oxygen:1,vel:[0,0,0]}));
  owner.setNozzles([
   {streamId:1,enabled:true,pos:[0,0,0],dir:[0,1,0],rx:0.1,rz:0.1,slab:0.05,birthsPerStep:16,speed:0,fuel:0.8,heat:0.9,soot:0,oxygen:1,sootYieldScale:0.0001},
  ]);
  await draw(1,{acquisitionMode:2,emitterBirthsPerStep:0,birthsEnabled:true,updateEnabled:true,reactionEnabled:true,maxAge:0.5});
  // Step 3 expires all nozzle carriers (age >= 0.5) inside update() without calling quenchStream!
  owner.setNozzles(null);
  await draw(3,{acquisitionMode:2,emitterBirthsPerStep:0,birthsEnabled:false,updateEnabled:true,reactionEnabled:true,maxAge:0.5});

  // Now acquire ordinary non-nozzle carriers into the pool without changing pool identity (same capacity!)
  // Actually acquisitionMode is part of poolIdentity, so use emitter/seed or keep acquisitionMode=1 after testing nozzle births in acquisitionMode=1!
  owner.setNozzles([
   {streamId:1,enabled:true,pos:[0,0,0],dir:[0,1,0],rx:0.1,rz:0.1,slab:0.05,birthsPerStep:16,speed:0,fuel:0.8,heat:0.9,soot:0,oxygen:1,sootYieldScale:0.0001},
  ]);
  await draw(1,{acquisitionMode:1,birthsEnabled:true,acquisitionSamples:1,refresh:0,updateEnabled:true,reactionEnabled:true,maxAge:0.5});
  owner.setNozzles(null);
  await draw(3,{acquisitionMode:1,birthsEnabled:false,refresh:0,updateEnabled:true,reactionEnabled:true,maxAge:0.5});
  // Birth 8 ordinary carriers (without resetting pool!) by turning birthsEnabled on at step 4 with maxAge=0!
  // Manually upload births without calling owner.reset():
  await draw(4,{acquisitionMode:1,birthsEnabled:true,acquisitionSamples:16,refresh:1,updateEnabled:false,reactionEnabled:false,maxAge:0});
  await draw(5,{acquisitionMode:1,birthsEnabled:false,refresh:0,updateEnabled:true,reactionEnabled:true,burnTime:1.0,sootYield:0.5,maxAge:0});
  // Also attempt quenchStream(1): must NOT kill the non-nozzle carriers!
  owner.quenchStream(1);
  await draw(6,{acquisitionMode:1,birthsEnabled:false,refresh:0,updateEnabled:false,reactionEnabled:false,maxAge:0});
  const recs=(await owner.sample()).records;
  let activeRecycled=0,maxSoot=0;
  for(let i=0;i<32;i++){
   if(recs[i*24+3]>0){activeRecycled++;maxSoot=Math.max(maxSoot,recs[i*24+22]);}
  }
  assert.ok(activeRecycled>0,'quenchStream(1) did not kill recycled non-nozzle carriers');
  assert.ok(maxSoot>0.05,`recycled non-nozzle carriers burn with unscaled sootYield rather than stale 0.0001x nozzle metadata (got maxSoot=${maxSoot})`);
 },{capacity:16}));
});

test('F4, F5, F6, F7.4 & F7.5 regression: flowAlignment=0 stretched anisotropy, blocksPerLevel=2 & subdivision=3 closure, receiver sub-texel invariance, stale-receipt clear, and full multi-axis GPU timing',async()=>{
 await withKaminosGpu(async({device})=>{
  const lamp=createLampIntegrator(device);
  try{
   // F7.5: blocksPerLevel = 2 and subdivision = 3 close 3D distributed energy conservation
   const repB2S3=await lamp.evaluateSyntheticAccounting({
    gridWidth:32,transport:1,subdivision:3,blocksPerLevel:2,albedo:0.5,
    participants:[
     {pos:[-0.3,0.1,0.0],Q:[5.0,2.0,1.0],M:0.2,radius:0.10},
     {pos:[0.25,-0.15,0.1],Q:[0,0,0],M:0.9,radius:0.14},
    ],
   });
   for(let c=0;c<3;c++){
    const gen=repB2S3.generated[c],sum=repB2S3.escaped[c]+repB2S3.scattered[c]+repB2S3.absorbed[c];
    assert.ok(Math.abs(sum-gen)/gen<5e-5,`subdivision=3 blocksPerLevel=2 channel ${c} energy closure: ${sum} vs ${gen}`);
   }

   // F7.5: Receiver sub-texel radius invariance (20x range: 0.005 .. 0.10)
   const recJ=[];
   for(const recR of [0.005,0.025,0.10]){
    const r=await lamp.evaluateSyntheticAccounting({
     gridWidth:32,transport:1,subdivision:2,albedo:0.5,
     participants:[
      {pos:[-0.7,0,0],Q:[6,6,6],M:0,radius:0.06},
      {pos:[0.7,0,0],Q:[0,0,0],M:0.02,radius:recR},
     ],
    });
    recJ.push(r.participantJ[1][0]);
   }
   const meanRecJ=recJ.reduce((a,b)=>a+b,0)/recJ.length;
   for(const j of recJ)assert.ok(Math.abs(j-meanRecJ)/meanRecJ<0.10,`receiver sub-texel J=${j} invariant across 20x radius (mean ${meanRecJ})`);
  }finally{lamp.dispose();}

  // F5, F6, F7.4 on full optical harness
  await withOpticalHarness(device,async({owner,setGrid,seedBirthRows,draw})=>{
   // F5: flowAlignment = 0 with stretch = 4.0 produces a 4:1 Y-elongated vertical extinction column, NOT an isotropic sphere!
   // On 4x4x4 Fine grid (cell centers at -0.75, -0.25, +0.25, +0.75), use |x|<0.35 for the central absorber and x>0.4 for receivers.
   setGrid(p=>Math.abs(p[0])<0.35?{fuel:0,heat:0,soot:4.5,oxygen:1}:(p[0]>0.4?{fuel:0,heat:0,soot:0.5,oxygen:1}:{fuel:0,heat:0,soot:0,oxygen:1}));
   seedBirthRows([
    {pos:[-0.6,0.26,0],emission:[12,12,12],thickness:0.4,pitch:0.08},
    {pos:[0,0,0],emission:[0,0,0],thickness:0.9,pitch:0.09},          // stretched Y absorber: rX=0.09, rY=0.36, rZ=0.09!
    {pos:[0.6,0.26,0],emission:[0,0,0],thickness:0.2,pitch:0.08},     // probe Y (behind vertical tip y=+0.26 < 0.36)
   ]);
   await draw(0,{birthsEnabled:true,flowAlignment:0,radius:1.0,stretch:4.0,thicknessRadius:1.0},{...makePerspectiveMatrix({},[0,0,2.4],[0,0,0])},{extinction:4.0,albedo:0});
   const jY=(await owner.sampleLampIllumination()).particles[2*4];

   seedBirthRows([
    {pos:[-0.6,0,0.26],emission:[12,12,12],thickness:0.4,pitch:0.08},
    {pos:[0,0,0],emission:[0,0,0],thickness:0.9,pitch:0.09},          // same stretched Y absorber: narrow along Z (rZ=0.09 << 0.26)!
    {pos:[0.6,0,0.26],emission:[0,0,0],thickness:0.2,pitch:0.08},     // probe Z (clear of narrow Z waist!)
   ]);
   await draw(0,{birthsEnabled:true,flowAlignment:0,radius:1.0,stretch:4.0,thicknessRadius:1.0},{...makePerspectiveMatrix({},[0,0,2.4],[0,0,0])},{extinction:4.0,albedo:0});
   const jZ=(await owner.sampleLampIllumination()).particles[2*4];
   assert.ok(jZ>0&&jY<jZ*0.75,`flowAlignment=0 stretch=4 absorber casts tall vertical Y shadow (${jY}) while leaving Z flank unblocked (${jZ})`);

   // F7.4: Bypassing LAMP (e.g. debugView=1 or showParticles=false) clears stale illumination receipt
   await draw(0,{birthsEnabled:false,showParticles:false});
   const bypassed=await owner.sampleLampIllumination();
   assert.equal(bypassed.available,false,'sampleLampIllumination reports unavailable when LAMP is bypassed');

   // F6: Multi-axis GPU timestamp span measures all axes*orders rather than 1/21 single-axis sample
   if(device.features.has('timestamp-query')){
    const timing=createParticleTiming(device);
    const directLamp=createLampIntegrator(device);
    try{
     await directLamp.evaluateSyntheticAccounting({gridWidth:32,transport:1,subdivision:1,participants:[{pos:[0,0,0],Q:[1,1,1],M:0.1,radius:0.1}]});
     const tSmall=await directLamp.measureSyntheticTiming({gridWidth:32,transport:1,subdivision:1,orders:1,timing,participants:[{pos:[0,0,0],Q:[1,1,1],M:0.1,radius:0.1}]});
     const tLarge=await directLamp.measureSyntheticTiming({gridWidth:32,transport:1,subdivision:3,orders:2,timing,participants:[{pos:[0,0,0],Q:[1,1,1],M:0.1,radius:0.1}]});
     assert.equal(tSmall.ok,true,`6-axis LAMP timing succeeds: ${JSON.stringify(tSmall)}`);
     assert.equal(tLarge.ok,true,`92-axis LAMP timing succeeds: ${JSON.stringify(tLarge)}`);
     assert.ok(tLarge.passes.lampTransport>tSmall.passes.lampTransport*4.0,`lampTransport timing scales with full axes*orders span (${tLarge.passes.lampTransport}ms vs ${tSmall.passes.lampTransport}ms)`);
    }finally{directLamp.dispose();timing.dispose();}
   }
  });
 });
});

test('F8 & F9 & active-nozzle F3 regression: paused optical edits invalidate LAMP cache without afterMaterialSubmit, out-of-box footprints taper smoothly without border spikes, and active-nozzle generation guard isolates recycled slots',async()=>{
 await withKaminosGpu(async({device})=>{
  // F9: Out-of-box participant whose center is just outside the lighting box (x = +2.25 on Lproj = 4.0 -> pu = 34.0 on N = 32)
  // must NOT renormalize 100% of its Q_i onto the boundary texel u = 31!
  const lamp=createLampIntegrator(device);
  try{
   const interior=await lamp.evaluateSyntheticAccounting({
    gridWidth:32,transport:1,subdivision:1,albedo:0.5,
    participants:[
     {pos:[1.80,0,0],Q:[10,10,10],M:0,radius:0.18}, // inside box near +X border (x = +1.80 < +2.0)
     {pos:[1.65,0,0],Q:[0,0,0],M:0.05,radius:0.08},
    ],
   });
   const grazing=await lamp.evaluateSyntheticAccounting({
    gridWidth:32,transport:1,subdivision:1,albedo:0.5,
    participants:[
     {pos:[2.28,0,0],Q:[10,10,10],M:0,radius:0.18}, // center outside +2.0 border; only faint Gaussian tail touches u = 31!
     {pos:[1.65,0,0],Q:[0,0,0],M:0.05,radius:0.08},
    ],
   });
   assert.ok(grazing.participantJ[1][0]<interior.participantJ[1][0]*0.25,`grazing out-of-box emitter tapers smoothly instead of dumping 100% Q_i onto border texel (${grazing.participantJ[1][0]} vs ${interior.participantJ[1][0]})`);
  }finally{lamp.dispose();}

  // F8: Paused edits to opacity, coverage, and material.albedo WITHOUT afterMaterialSubmit must invalidate LAMP cache!
  const owner=createOpticalParticles(device,{transparent:true,indexedQuads:true,fusedResolve:false});
  const dims=[4,4,4],cellCount=64,capacity=32,outputSize=32;
  const fine=device.createBuffer({size:cellCount*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  const reactants=device.createTexture({size:dims,dimension:'3d',format:'rg32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const mat=new Float32Array(cellCount*16),ox=new Float32Array(cellCount*2);
  for(let i=0;i<cellCount;i++){mat.set([1.2,0.8,0.6,0],i*16+4);ox.set([1,0],i*2);}
  device.queue.writeBuffer(fine,0,mat);
  device.queue.writeTexture({texture:reactants},ox,{bytesPerRow:dims[0]*8,rowsPerImage:dims[1]},dims);
  const births=device.createBuffer({size:capacity*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  const rows=new Float32Array(capacity*16);
  rows.set([8,4,1,1, -0.4,0,0,1, 0,0.3,1,0.16, 8,4,1,0],0);
  rows.set([0,0,0,1,  0.4,0,0,1, 0,0.3,1,0.18, 0,0,0,0],16);
  device.queue.writeBuffer(births,0,rows);
  const uniform=device.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const sf=new Float32Array(60);sf.set([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);sf.set([0,2/dims[0],2/dims[0],0],28);device.queue.writeBuffer(uniform,0,sf);
  const target=device.createTexture({size:[outputSize,outputSize],format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const depth=device.createTexture({size:[outputSize,outputSize],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  const camera=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,1,0,0,0,1,0]);
  const cam=makePerspectiveMatrix({},[0,0,2.4],[0,0,0]);
  const source={buffer:births,uniform,width:capacity,height:1,samples:2,pixels:capacity,outputWidth:outputSize,outputHeight:outputSize,step:0,held:false,backtrace:0,reactionStepScale:1,viewProj:cam.vp};

  const runDraw=async({step=0,held=false,settings={},material={density:1,extinction:2,albedo:0.5}}={})=>{
   source.step=step;source.held=held;
   const e=device.createCommandEncoder();
   const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});dp.end();
   // Intentionally OMIT afterMaterialSubmit to test F8!
   const state=owner.encode(e,{
    view:target.createView(),format:'rgba16float',source,fine,reactants,dims,
    invViewProj:cam.inverse,depthZeroToOne:false,cameraValues:camera,depth,identity:'f8-fixture',material,
    settings:{enabled:true,acquisitionMode:1,capacity,acquisitionSamples:2,refresh:0,depthMode:1,depthSlices:16,depthScale:1,reactionEnabled:false,transportEnabled:false,exchangeEnabled:false,groupingEnabled:false,stateLife:0,lampEnabled:true,lampGridWidth:16,lampTransport:1,lampSubdivision:1,...settings},
   });
   device.queue.submit([e.finish()]);
   await device.queue.onSubmittedWorkDone();
   return state;
  };
  try{
   const s0=await runDraw({step:0,held:false,settings:{birthsEnabled:true,opacity:1.0}});
   assert.equal(s0.lamp.reused,false);
   // Pure camera/paused redraw with identical parameters MUST reuse cached buffers:
   const sHeldReuse=await runDraw({step:0,held:true,settings:{birthsEnabled:false,opacity:1.0}});
   assert.equal(sHeldReuse.lamp.reused,true,'identical paused redraw reuses cached world-space LAMP buffers');
   const jOpacity1=(await owner.sampleLampIllumination()).particles[1*4];

   // Paused edit to opacity MUST invalidate cache and change extinction-attenuated illumination!
   const sOpacityEdit=await runDraw({step:0,held:true,settings:{birthsEnabled:false,opacity:4.0}});
   assert.equal(sOpacityEdit.lamp.reused,false,'paused opacity edit invalidates LAMP cache');
   const jOpacity4=(await owner.sampleLampIllumination()).particles[1*4];
   assert.ok(jOpacity1>0&&jOpacity4<jOpacity1*0.85,`paused opacity edit updates LAMP illumination (${jOpacity1} -> ${jOpacity4})`);

   // Paused edit to coverage curves MUST invalidate cache!
   const sCoverageEdit=await runDraw({step:0,held:true,settings:{birthsEnabled:false,opacity:4.0,coverage:{smoke:{radius:1.6},opacity:[[0,1.5],[1,1.5]]}}});
   assert.equal(sCoverageEdit.lamp.reused,false,'paused coverage edit invalidates LAMP cache');

   // Paused edit to material.albedo WITHOUT afterMaterialSubmit MUST invalidate cache!
   const sAlbedoEdit=await runDraw({step:0,held:true,settings:{birthsEnabled:false,opacity:4.0,coverage:{smoke:{radius:1.6},opacity:[[0,1.5],[1,1.5]]}},material:{density:1,extinction:2,albedo:0.1}});
   assert.equal(sAlbedoEdit.lamp.reused,false,'paused material.albedo edit without afterMaterialSubmit invalidates LAMP cache');

   // Paused edit to maxAge under lifetime coverage curves MUST invalidate cache (N1)!
   const sMaxAgeBase=await runDraw({step:0,held:true,settings:{birthsEnabled:false,opacity:4.0,maxAge:10,coverage:{basis:'lifetime',smoke:{radius:1.6},opacity:[[0,0.5],[1,1.8]]}},material:{density:1,extinction:2,albedo:0.1}});
   assert.equal(sMaxAgeBase.lamp.reused,false);
   const sMaxAgeEdit=await runDraw({step:0,held:true,settings:{birthsEnabled:false,opacity:4.0,maxAge:2,coverage:{basis:'lifetime',smoke:{radius:1.6},opacity:[[0,0.5],[1,1.8]]}},material:{density:1,extinction:2,albedo:0.1}});
   assert.equal(sMaxAgeEdit.lamp.reused,false,'paused maxAge edit invalidates LAMP cache');

   // Active-nozzle F3 guard (WITHOUT calling setNozzles(null)): disabled nozzle stays configured while slots recycle!
   // Zero fine-grid soot first (N2) so recycled non-nozzle slots start with soot = 0 and can only reach >0.05 via unscaled reaction!
   for(let i=0;i<cellCount;i++)mat.set([1.2,0.8,0.0,0],i*16+4);
   device.queue.writeBuffer(fine,0,mat);
   owner.reset();
   owner.setNozzles([
    {streamId:1,enabled:true,pos:[0,0,0],dir:[0,1,0],rx:0.1,rz:0.1,slab:0.05,birthsPerStep:32,speed:0,fuel:0.8,heat:0.9,soot:0,oxygen:1,sootYieldScale:0.0001},
   ]);
   await runDraw({step:1,held:false,settings:{birthsEnabled:true,acquisitionSamples:1,updateEnabled:true,reactionEnabled:true,maxAge:0.5}});
   // Disable nozzle births (keeping nozzle array non-null so clearMetaPending is NOT used!) and let step 3 expire all slots:
   owner.setNozzles([
    {streamId:1,enabled:false,pos:[0,0,0],dir:[0,1,0],rx:0.1,rz:0.1,slab:0.05,birthsPerStep:32,speed:0,fuel:0.8,heat:0.9,soot:0,oxygen:1,sootYieldScale:0.0001},
   ]);
   await runDraw({step:3,held:false,settings:{birthsEnabled:false,updateEnabled:true,reactionEnabled:true,maxAge:0.5}});
   // Recycle slots via camera/source births while nozzle config remains active:
   source.samples=32;
   await runDraw({step:4,held:false,settings:{birthsEnabled:true,acquisitionSamples:32,refresh:1,updateEnabled:false,reactionEnabled:false,maxAge:0}});
   await runDraw({step:5,held:false,settings:{birthsEnabled:false,updateEnabled:true,reactionEnabled:true,burnTime:1.0,sootYield:0.5,maxAge:0}});
   owner.quenchStream(1);
   await runDraw({step:6,held:false,settings:{birthsEnabled:false,updateEnabled:false,reactionEnabled:false,maxAge:0}});
   const recs=(await owner.sample()).records;
   let live=0,peakSoot=0;
   for(let i=0;i<capacity;i++){if(recs[i*24+3]>0){live++;peakSoot=Math.max(peakSoot,recs[i*24+22]);}}
   assert.ok(live>0&&peakSoot>0.05,`birthGenerations shader guard protects recycled slots even while nozzles stay configured (live=${live}, peakSoot=${peakSoot})`);
  }finally{
   owner.dispose();births.destroy();uniform.destroy();fine.destroy();reactants.destroy();target.destroy();depth.destroy();
  }

  // Carried-heat cumulative grid transfer (cc/pickle-grid-heat-0101) + LAMP composition check:
  // A cooling soot cloud transferring 50% of its optical thickness via coverage.gridTransfer stays dark on its own
  // and scatters world-space firelight continuously across both the remaining 50% particle carriers and 50% grid smoke!
  await withOpticalHarness(device,async({owner:hOwner,setGrid,seedBirthRows,draw,readPixels})=>{
   setGrid(p=>p[0]<0?{fuel:0.9,heat:1.1,soot:0.1,oxygen:1}:{fuel:0,heat:0.10,soot:1.5,oxygen:1});
   seedBirthRows([
    {pos:[-0.55,0,0],emission:[6.0,3.0,0.8],thickness:0.35,pitch:0.18}, // hot flame emitter (heat=1.1 -> 0% gridTransfer)
    {pos:[0.35,0,0],emission:[0,0,0],thickness:0.30,pitch:0.20},        // cool soot parcel (heat=0.10 -> 50% gridTransfer!)
   ]);
   const cam5=makePerspectiveMatrix({fovY:Math.PI/3,aspect:1,near:0.2,far:8},[0,0,2.2],[0,0,0],[0,1,0]);
   const curve={
    basis:'heat',heatMax:1.0,
    gridTransfer:{enabled:true,points:[[0,1],[0.10,0.5],[0.20,0],[1,0]]},
   };
   await draw(0,{birthsEnabled:true,smokeHandoff:0,smokeGridWidth:16,coverage:curve,cooling:1e9,smokeLife:1e9},cam5);
   await draw(1,{birthsEnabled:false,updateEnabled:true,smokeHandoff:1,smokeGridWidth:16,coverage:curve,cooling:1e9,smokeLife:1e9},cam5);
   const snap=await hOwner.smokeSnapshot();
   const recs2=(await hOwner.sample()).records;
   let sootSlot=-1;
   for(let i=0;i<512;i++){if(recs2[i*24+3]>0&&recs2[i*24]>0.1){sootSlot=i;break;}}
   assert.ok(snap.soot>0,'carried-heat gridTransfer deposited partial soot share to persistent smoke');
   assert.ok(sootSlot>=0&&recs2[sootSlot*24+19]>0.10&&recs2[sootSlot*24+19]<0.20,`carrier retained ~50% of its original 0.30 thickness (slot=${sootSlot}, interval=${sootSlot>=0?recs2[sootSlot*24+19]:0})`);
   let maxHotSoot=0;
   for(let k=0;k<snap.records.length;k+=4)maxHotSoot=Math.max(maxHotSoot,snap.records[k+2]);
   assert.equal(maxHotSoot,0,'cool heat=0.10 (460 K < 650 K) heat-curve smoke transfer stays strictly non-incandescent');
   const illum=await hOwner.sampleLampIllumination();
   assert.ok(illum.particles[sootSlot*4]>0,'remaining 50% particle soot receives LAMP firelight');
   assert.ok(illum.activeParticipants>2,`transferred 50% persistent grid soot voxels participate in LAMP snapshot (activeParticipants=${illum.activeParticipants})`);
   const pxLit=await readPixels();
   let rightLit=0;
   for(let y=0;y<32;y++)for(let x=18;x<32;x++){const o=(y*32+x)*4;rightLit+=pxLit[o]+pxLit[o+1]+pxLit[o+2];}
   await draw(1,{birthsEnabled:false,updateEnabled:false,smokeHandoff:1,smokeGridWidth:16,coverage:curve,lampEnabled:false},cam5);
   const pxNoLamp=await readPixels();
   let rightNoLamp=0;
   for(let y=0;y<32;y++)for(let x=18;x<32;x++){const o=(y*32+x)*4;rightNoLamp+=pxNoLamp[o]+pxNoLamp[o+1]+pxNoLamp[o+2];}
   assert.ok(rightLit>0.008&&rightNoLamp<1e-4,`rendered frame displays combined particle + heat-transferred grid scattering (${rightLit} vs ${rightNoLamp} without LAMP)`);
  });
 });
});
