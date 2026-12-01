// Volumetric sub-primitive detail inside existing 3D Gaussian carriers (Play 2, Stage 1).
// Uses one shared tileable mipmapped 64^3 rgba8unorm 3D volume (mean-preserving across mips)
// sampled in world-coherent flow-advected 3D coordinates with adaptive 0 / 1 / 2 hardware taps.

export const PARTICLE_DETAIL_DEFAULTS=Object.freeze({
 detailStrength:0,
 detailTaps:0,
 detailScale:1.5,
 detailCoreShift:.5,
 detailSmokeCarve:.7,
 detailBurialFade:0,
});

export function validateParticleDetailSettings(s){
 for(const k of ['detailStrength','detailCoreShift','detailSmokeCarve','detailBurialFade']){
  if(!(s[k]>=0&&s[k]<=1))throw Error('Particle '+k+' must be between zero and one');
 }
 if(!(s.detailScale>0&&Math.fround(s.detailScale)>0))throw Error('Particle detailScale must be positive');
 if(!Number.isInteger(s.detailTaps)||![0,1,2].includes(s.detailTaps))throw Error('Particle detailTaps must be 0 (auto), 1 or 2');
 return s;
}

export const PARTICLE_DETAIL_WGSL=/* wgsl */`
struct ParticleDetailParams {
 controls:vec4<f32>, // x: strength, y: scale, z: coreShift, w: smokeCarve
 flags:vec4<f32>,    // x: burialFade, y: tapsMode (0=auto, 1=1-tap, 2=2-tap), z: size (64), w: advectY (world units, frozen when paused)
}
@group(0) @binding(17) var<uniform> detailParams:ParticleDetailParams;
@group(0) @binding(18) var detailVolume:texture_3d<f32>;
@group(0) @binding(19) var detailSampler:sampler;

struct ParticleDetailVertex {
 uvwMid:vec3<f32>,
 uvwStep:vec3<f32>,
 state:vec4<f32>, // x: effStrengthBase, y: baseLod, z: spare, w: useTwoFlag (>0.5 => 2-tap chord)
}

fn particleDetailVertex(
 centerWorld:vec3<f32>,
 optClip:vec4<f32>,
 inverseVp:mat4x4<f32>,
 effRadius:vec3<f32>,
 flowAxis:vec3<f32>,
 radiusPx:f32,
 deposit:bool
)->ParticleDetailVertex{
 let screenFade=select(smoothstep(3.5,6.5,radiusPx),smoothstep(1.5,3.0,radiusPx),deposit);
 let effStrengthBase=detailParams.controls.x*screenFade;
 let worldFreq=detailParams.controls.y*0.9;
 let minWorldR=min(effRadius.x,min(effRadius.y,effRadius.z));
 let worldPerPx=max(minWorldR,1e-5)/max(radiusPx,0.5);
 let texelsPerPx=detailParams.flags.z*worldFreq*worldPerPx;
 let baseLod=clamp(log2(max(texelsPerPx,1.0)),0.0,6.0);

 let wPointH=inverseVp*optClip;
 let wPoint=select(centerWorld,wPointH.xyz/wPointH.w,abs(wPointH.w)>1e-12);
 let freq3=vec3<f32>(1.0,0.65,1.0)*worldFreq;
 let uvwMid=(wPoint-vec3<f32>(0.0,detailParams.flags.w,0.0))*freq3;

 let tapsMode=u32(detailParams.flags.y+0.5);
 let useTwo=!deposit&&(tapsMode==2u||(tapsMode==0u&&radiusPx>=18.0));
 var uvwStep=vec3<f32>(0.0);
 if(useTwo){
  var ex=vec3<f32>(1.0,0.0,0.0);
  var ey=vec3<f32>(0.0,1.0,0.0);
  var ez=vec3<f32>(0.0,0.0,1.0);
  if(any(flowAxis!=vec3<f32>(0.0,1.0,0.0))){
   ex=normalize(cross(flowAxis,select(vec3<f32>(0.0,0.0,1.0),vec3<f32>(1.0,0.0,0.0),abs(flowAxis.z)>.99)));
   ey=flowAxis;
   ez=cross(ex,ey);
  }
  let invR=1.0/max(effRadius,vec3<f32>(1e-5));
  let ndc=optClip.xy/max(abs(optClip.w),1e-12)*select(-1.0,1.0,optClip.w>=0.0);
  let pAh=inverseVp*vec4<f32>(ndc,0.1,1.0);
  let pBh=inverseVp*vec4<f32>(ndc,0.5,1.0);
  let pA=select(centerWorld,pAh.xyz/pAh.w,abs(pAh.w)>1e-12);
  let pB=select(centerWorld+vec3<f32>(0.0,0.0,1.0),pBh.xyz/pBh.w,abs(pBh.w)>1e-12);
  let rawDir=pB-pA;
  let rayDir=select(vec3<f32>(0.0,0.0,1.0),normalize(rawDir),dot(rawDir,rawDir)>1e-20);
  let qDirW=vec3<f32>(dot(rayDir,ex),dot(rayDir,ey),dot(rayDir,ez))*invR;
  let sigmaWorldAlongRay=1.0/max(length(qDirW),1e-5);
  let chordBlend=select(1.0,smoothstep(18.0,26.0,radiusPx),tapsMode==0u);
  uvwStep=rayDir*(sigmaWorldAlongRay*chordBlend)*freq3;
 }
 return ParticleDetailVertex(uvwMid,uvwStep,vec4<f32>(effStrengthBase,baseLod,0.0,select(0.0,1.0,useTwo)));
}

fn particleDetailBurialKeep(beforeTau:f32,baseLight:vec3<f32>,baseSelfTau:f32)->f32{
 let burialStrength=detailParams.flags.x;
 if(burialStrength<=0.0||beforeTau<=0.15){return 1.0;}
 let beforeVis=exp(-beforeTau);
 let visLight=max(baseLight.r,max(baseLight.g,baseLight.b))*beforeVis;
 let visSmoke=(1.0-exp(-baseSelfTau))*beforeVis*detailParams.controls.w;
 let visContrast=max(visLight,visSmoke);
 let fade=smoothstep(0.15,0.6,beforeTau)*burialStrength;
 return mix(1.0,smoothstep(0.02,0.16,visContrast),fade);
}

// Returns vec2(uEmit, uTau) where each is in [-effStrength, +effStrength] with mean 0.
fn particleDetailSample(
 uvwMid:vec3<f32>,
 uvwStep:vec3<f32>,
 state:vec4<f32>,
 local:vec2<f32>,
 burialKeep:f32,
 baseSelfTau:f32
)->vec2<f32>{
 let effStrength=state.x*burialKeep;
 if(effStrength<=0.001){return vec2<f32>(0.0);}
 let lod=min(6.0,state.y+(1.0-burialKeep)*2.0);
 if(state.w<0.5){
  let n=textureSampleLevel(detailVolume,detailSampler,uvwMid,lod).w;
  let u=(2.0*n-1.0)*effStrength;
  return vec2<f32>(u,u);
 }
 let halfChord=sqrt(max(0.0,6.25-dot(local,local)));
 let stepUvw=uvwStep*min(0.85,0.5*halfChord);
 let nFront=textureSampleLevel(detailVolume,detailSampler,uvwMid-stepUvw,lod).w;
 let nBack=textureSampleLevel(detailVolume,detailSampler,uvwMid+stepUvw,lod).w;
 let uFront=(2.0*nFront-1.0)*effStrength;
 let wispFront=max(0.0,1.0+uFront*detailParams.controls.w);
 let wBack=exp(-0.5*baseSelfTau*wispFront);
 let nEmit=(nFront+wBack*nBack)/(1.0+wBack);
 let nTau=0.5*(nFront+nBack);
 return vec2<f32>((2.0*nEmit-1.0)*effStrength,(2.0*nTau-1.0)*effStrength);
}

// Luminance-conserving filled hot-core / cool-rim chromatic ramp + mean-preserving intensity modulation.
fn particleDetailEmission(light:vec3<f32>,uEmit:f32)->vec3<f32>{
 let amp=max(0.0,1.0+uEmit);
 let coreShift=detailParams.controls.z;
 if(coreShift<=0.0||abs(uEmit)<=1e-4){return light*amp;}
 let luma=dot(light,vec3<f32>(0.2126,0.7152,0.0722));
 if(luma<=1e-6){return light*amp;}
 let hot=max(uEmit,0.0)*coreShift;
 let cool=max(-uEmit,0.0)*coreShift;
 let coolColor=light*vec3<f32>(1.0+0.25*cool,max(0.05,1.0-0.55*cool),max(0.02,1.0-0.85*cool));
 let peak=max(light.r,max(light.g,light.b));
 let hotTarget=max(light,vec3<f32>(peak,peak*0.88,peak*0.62));
 var shifted=mix(coolColor,hotTarget,clamp(hot*0.85,0.0,1.0));
 let lumaShifted=dot(shifted,vec3<f32>(0.2126,0.7152,0.0722));
 if(lumaShifted>1e-6){shifted*=luma/lumaShifted;}
 return shifted*amp;
}
`;

function mulberry32(seed){
 let a=seed>>>0;
 return ()=>{
  a=(a+0x6d2b79f5)>>>0;
  let t=Math.imul(a^(a>>>15),1|a);
  t=(t+Math.imul(t^(t>>>7),61|t))^t;
  return ((t^(t>>>14))>>>0)/4294967296;
 };
}

function makePeriodicPoints(cells,rng){
 const pts=new Float32Array(cells*cells*cells*3);
 for(let z=0;z<cells;z++)for(let y=0;y<cells;y++)for(let x=0;x<cells;x++){
  const i=((z*cells+y)*cells+x)*3;
  pts[i]=x+rng();pts[i+1]=y+rng();pts[i+2]=z+rng();
 }
 return pts;
}

function worleyInverted(px,py,pz,cells,pts){
 const mask=cells-1;
 const fx=px*cells,fy=py*cells,fz=pz*cells;
 const bx=Math.floor(fx),by=Math.floor(fy),bz=Math.floor(fz);
 let minD2=1e9;
 for(let dz=-1;dz<=1;dz++){
  const cz=(bz+dz)&mask,oz=bz+dz-cz;
  for(let dy=-1;dy<=1;dy++){
   const cy=(by+dy)&mask,oy=by+dy-cy;
   for(let dx=-1;dx<=1;dx++){
    const cx=(bx+dx)&mask,ox=bx+dx-cx;
    const i=((cz*cells+cy)*cells+cx)*3;
    const vx=pts[i]+ox-fx,vy=pts[i+1]+oy-fy,vz=pts[i+2]+oz-fz;
    const d2=vx*vx+vy*vy+vz*vz;
    if(d2<minD2)minD2=d2;
   }
  }
 }
 return Math.max(0,1-Math.sqrt(minD2)/.88);
}

function makePeriodicValueGrid(cells,rng){
 const g=new Float32Array(cells*cells*cells);
 for(let i=0;i<g.length;i++)g[i]=rng()*2-1;
 return g;
}

function samplePeriodicSmooth(grid,cells,u,v,w){
 const mask=cells-1;
 const fx=u*cells,fy=v*cells,fz=w*cells;
 const x0=Math.floor(fx)&mask,y0=Math.floor(fy)&mask,z0=Math.floor(fz)&mask;
 const x1=(x0+1)&mask,y1=(y0+1)&mask,z1=(z0+1)&mask;
 const tx=fx-Math.floor(fx),ty=fy-Math.floor(fy),tz=fz-Math.floor(fz);
 const sx=tx*tx*(3-2*tx),sy=ty*ty*(3-2*ty),sz=tz*tz*(3-2*tz);
 const at=(x,y,z)=>grid[(z*cells+y)*cells+x];
 const c00=at(x0,y0,z0)*(1-sx)+at(x1,y0,z0)*sx;
 const c10=at(x0,y1,z0)*(1-sx)+at(x1,y1,z0)*sx;
 const c01=at(x0,y0,z1)*(1-sx)+at(x1,y0,z1)*sx;
 const c11=at(x0,y1,z1)*(1-sx)+at(x1,y1,z1)*sx;
 return (c00*(1-sy)+c10*sy)*(1-sz)+(c01*(1-sy)+c11*sy)*sz;
}

function buildCurlField(gridSize,rng){
 const pX=makePeriodicValueGrid(4,rng),pY=makePeriodicValueGrid(4,rng),pZ=makePeriodicValueGrid(4,rng);
 const qX=makePeriodicValueGrid(8,rng),qY=makePeriodicValueGrid(8,rng),qZ=makePeriodicValueGrid(8,rng);
 const pot=new Float32Array(gridSize*gridSize*gridSize*3);
 for(let z=0;z<gridSize;z++)for(let y=0;y<gridSize;y++)for(let x=0;x<gridSize;x++){
  const u=x/gridSize,v=y/gridSize,w=z/gridSize,i=((z*gridSize+y)*gridSize+x)*3;
  pot[i]=samplePeriodicSmooth(pX,4,u,v,w)+.45*samplePeriodicSmooth(qX,8,u,v,w);
  pot[i+1]=samplePeriodicSmooth(pY,4,u,v,w)+.45*samplePeriodicSmooth(qY,8,u,v,w);
  pot[i+2]=samplePeriodicSmooth(pZ,4,u,v,w)+.45*samplePeriodicSmooth(qZ,8,u,v,w);
 }
 const curl=new Float32Array(gridSize*gridSize*gridSize*3);
 const mask=gridSize-1;
 let maxMag=1e-6;
 for(let z=0;z<gridSize;z++)for(let y=0;y<gridSize;y++)for(let x=0;x<gridSize;x++){
  const at=(cx,cy,cz,c)=>pot[(((cz&mask)*gridSize+(cy&mask))*gridSize+(cx&mask))*3+c];
  const dzy=(at(x,y+1,z,2)-at(x,y-1,z,2))*.5;
  const dyz=(at(x,y,z+1,1)-at(x,y,z-1,1))*.5;
  const dxz=(at(x,y,z+1,0)-at(x,y,z-1,0))*.5;
  const dzx=(at(x+1,y,z,2)-at(x-1,y,z,2))*.5;
  const dyx=(at(x+1,y,z,1)-at(x-1,y,z,1))*.5;
  const dxy=(at(x,y+1,z,0)-at(x,y-1,z,0))*.5;
  const vx=dzy-dyz,vy=dxz-dzx,vz=dyx-dxy;
  const i=((z*gridSize+y)*gridSize+x)*3;
  curl[i]=vx;curl[i+1]=vy;curl[i+2]=vz;
  maxMag=Math.max(maxMag,Math.hypot(vx,vy,vz));
 }
 const scale=.175/maxMag;
 for(let i=0;i<curl.length;i++)curl[i]*=scale;
 return curl;
}

function sampleCurl(curl,gridSize,u,v,w,out){
 const mask=gridSize-1;
 const fx=u*gridSize,fy=v*gridSize,fz=w*gridSize;
 const x0=Math.floor(fx)&mask,y0=Math.floor(fy)&mask,z0=Math.floor(fz)&mask;
 const x1=(x0+1)&mask,y1=(y0+1)&mask,z1=(z0+1)&mask;
 const tx=fx-Math.floor(fx),ty=fy-Math.floor(fy),tz=fz-Math.floor(fz);
 for(let c=0;c<3;c++){
  const at=(x,y,z)=>curl[((z*gridSize+y)*gridSize+x)*3+c];
  const c00=at(x0,y0,z0)*(1-tx)+at(x1,y0,z0)*tx;
  const c10=at(x0,y1,z0)*(1-tx)+at(x1,y1,z0)*tx;
  const c01=at(x0,y0,z1)*(1-tx)+at(x1,y0,z1)*tx;
  const c11=at(x0,y1,z1)*(1-tx)+at(x1,y1,z1)*tx;
  out[c]=(c00*(1-ty)+c10*ty)*(1-tz)+(c01*(1-ty)+c11*ty)*tz;
 }
}

function packMipRgba(scalar,dim){
 const out=new Uint8Array(dim*dim*dim*4),mask=dim-1;
 const at=(x,y,z)=>scalar[((z&mask)*dim+(y&mask))*dim+(x&mask)];
 for(let z=0;z<dim;z++)for(let y=0;y<dim;y++)for(let x=0;x<dim;x++){
  const idx=(z*dim+y)*dim+x,o=idx*4;
  const gx=dim>1?(at(x+1,y,z)-at(x-1,y,z))*.5:0;
  const gy=dim>1?(at(x,y+1,z)-at(x,y-1,z))*.5:0;
  const gz=dim>1?(at(x,y,z+1)-at(x,y,z-1))*.5:0;
  const inv=1/Math.sqrt(gx*gx+gy*gy+gz*gz+1e-4);
  out[o]=Math.max(0,Math.min(255,Math.round((gx*inv*.5+.5)*255)));
  out[o+1]=Math.max(0,Math.min(255,Math.round((gy*inv*.5+.5)*255)));
  out[o+2]=Math.max(0,Math.min(255,Math.round((gz*inv*.5+.5)*255)));
  out[o+3]=Math.max(0,Math.min(255,Math.round(scalar[idx]*255)));
 }
 return out;
}

const mipCache=new Map();

export function bakeParticleDetailMips(size=64){
 if(mipCache.has(size))return mipCache.get(size);
 if(!Number.isInteger(size)||size<4||(size&(size-1))!==0)throw Error('Detail volume size must be a power of two >= 4');
 const rng=mulberry32(0x51a7f3c9);
 const pts4=makePeriodicPoints(4,rng),pts8=makePeriodicPoints(8,rng);
 const fbm4=makePeriodicValueGrid(4,rng),fbm8=makePeriodicValueGrid(8,rng),fbm16=makePeriodicValueGrid(16,rng);
 const curlSize=16,curlA=buildCurlField(curlSize,rng),curlB=buildCurlField(curlSize,rng);
 const d1=[0,0,0],d2=[0,0,0];
 const count=size*size*size,raw=new Float32Array(count);
 let sum=0,sumSq=0;
 const wrap=v=>v-Math.floor(v);
 for(let z=0;z<size;z++)for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  // Two-stage divergence-free curl warp breaks Voronoi polygons into organic
  // turbulent billows and curling flame tongues while staying 100% tileable.
  const u=(x+.5)/size,v=(y+.5)/size,w=(z+.5)/size;
  sampleCurl(curlA,curlSize,u,v,w,d1);
  const u1=wrap(u+d1[0]),v1=wrap(v+d1[1]*.65),w1=wrap(w+d1[2]);
  sampleCurl(curlB,curlSize,wrap(u1*2),wrap(v1*2),wrap(w1*2),d2);
  const wu=wrap(u1+d2[0]*.45),wv=wrap(v1+d2[1]*.35),ww=wrap(w1+d2[2]*.45);
  // Curl-warped inverted Worley billows (plump lobes + dark turbulent folds)
  const b1=worleyInverted(wu,wv,ww,4,pts4);
  const b2=worleyInverted(wu,wv,ww,8,pts8);
  const billow=.65*Math.pow(b1,.9)+.35*Math.pow(b2,.95);
  // Multi-octave curl-advected filament fBM (wispy flame licks & soot ribbons)
  const n1=.5+.5*samplePeriodicSmooth(fbm4,4,wu,wv,ww);
  const n2=.5+.5*samplePeriodicSmooth(fbm8,8,wu,wv,ww);
  const n3=.5+.5*samplePeriodicSmooth(fbm16,16,wu,wv,ww);
  const fbm=.52*n1+.31*n2+.17*n3;
  // Combine organic billowing pockets with streaky turbulent filaments
  const val=.48*billow+.52*fbm;
  const idx=(z*size+y)*size+x;
  raw[idx]=val;sum+=val;sumSq+=val*val;
 }
 const rawMean=sum/count,rawStd=Math.sqrt(Math.max(1e-8,sumSq/count-rawMean*rawMean));
 const gain=.28/rawStd;
 // Bisect shift so post-clamp mean is exactly 0.5000 (mean-preserving wisp across all mips).
 let lo=-.5,hi=.5;
 for(let iter=0;iter<14;iter++){
  const mid=(lo+hi)*.5;let m=0;
  for(let i=0;i<count;i++)m+=Math.max(0,Math.min(1,.5+(raw[i]-rawMean)*gain+mid));
  if(m/count<.5)lo=mid;else hi=mid;
 }
 const shift=(lo+hi)*.5;
 let cur=new Float32Array(count);
 for(let i=0;i<count;i++)cur[i]=Math.max(0,Math.min(1,.5+(raw[i]-rawMean)*gain+shift));

 const levels=[];
 let dim=size,totalBytes=0;
 while(dim>=1){
  const rgba=packMipRgba(cur,dim);
  let mean=0;for(let i=3;i<rgba.length;i+=4)mean+=rgba[i]/255;
  mean/=dim*dim*dim;
  levels.push({size:dim,rgba,mean});
  totalBytes+=rgba.byteLength;
  if(dim===1)break;
  const nextDim=dim>>1,next=new Float32Array(nextDim*nextDim*nextDim);
  for(let z=0;z<nextDim;z++)for(let y=0;y<nextDim;y++)for(let x=0;x<nextDim;x++){
   let acc=0;
   for(let dz=0;dz<2;dz++)for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
    acc+=cur[(((z*2+dz)*dim+(y*2+dy))*dim)+(x*2+dx)];
   }
   next[(z*nextDim+y)*nextDim+x]=acc*.125;
  }
  cur=next;dim=nextDim;
 }
 const result=Object.freeze({size,mipCount:levels.length,totalBytes,levels:Object.freeze(levels)});
 mipCache.set(size,result);
 return result;
}

export function createParticleDetailResources(device,{size=64}={}){
 let texture=null,sampler=null,params=null,bytes=0;
 const uniformData=new Float32Array(8);
 function ensure(){
  if(texture)return;
  const baked=bakeParticleDetailMips(size);
  texture=device.createTexture({
   label:'Play-2 volumetric sub-primitive detail 3D volume',
   size:[size,size,size],dimension:'3d',mipLevelCount:baked.mipCount,format:'rgba8unorm',
   usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST,
  });
  for(let mip=0;mip<baked.mipCount;mip++){
   const {size:d,rgba}=baked.levels[mip];
   device.queue.writeTexture({texture,mipLevel:mip},rgba,{bytesPerRow:d*4,rowsPerImage:d},[d,d,d]);
  }
  sampler=device.createSampler({
   label:'Play-2 volumetric detail trilinear repeat',
   addressModeU:'repeat',addressModeV:'repeat',addressModeW:'repeat',
   magFilter:'linear',minFilter:'linear',mipmapFilter:'linear',
  });
  params=device.createBuffer({label:'Play-2 volumetric detail params',size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  bytes=baked.totalBytes+32;
 }
 return {
  ensure,
  update(s,advectY=0){
   ensure();
   uniformData[0]=s.detailStrength;
   uniformData[1]=s.detailScale;
   uniformData[2]=s.detailCoreShift;
   uniformData[3]=s.detailSmokeCarve;
   uniformData[4]=s.detailBurialFade;
   uniformData[5]=s.detailTaps;
   uniformData[6]=size;
   uniformData[7]=advectY;
   device.queue.writeBuffer(params,0,uniformData);
  },
  entries(){
   ensure();
   return [
    {binding:17,resource:{buffer:params}},
    {binding:18,resource:texture.createView({dimension:'3d'})},
    {binding:19,resource:sampler},
   ];
  },
  get bytes(){return bytes;},
  get allocated(){return !!texture;},
  dispose(){
   const old=[texture,params].filter(Boolean);
   texture=null;sampler=null;params=null;bytes=0;
   if(old.length)queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(x=>x.destroy())));
  },
 };
}
