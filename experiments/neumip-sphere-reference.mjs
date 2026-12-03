import {ClampToEdgeWrapping,DataTexture,FloatType,Matrix3,Matrix4,MeshBasicMaterial,
  NearestFilter,NoColorSpace,RepeatWrapping,RGBAFormat,Vector3} from '../lib/three.webgpu.js';
import {SurfaceMaterialTeacher} from '../surface-material-teacher.mjs';

const fract=x=>x-Math.floor(x);
const saturate=x=>Math.max(0,Math.min(1,x));

export function sphereReferenceFrame(u,v){
 const phi=2*Math.PI*u,theta=Math.PI*(1-v);
 const sin=Math.sin(phi),cos=Math.cos(phi),ring=Math.sin(theta);
 return {
  normal:new Vector3(-cos*ring,Math.cos(theta),sin*ring),
  tangent:new Vector3(sin,0,cos),
 };
}

function hemisphereXY(direction,tangent,bitangent){
 const u=-direction.dot(tangent),v=-direction.dot(bitangent);
 // The float32 query format must remain inside the open hemisphere.
 const scale=Math.min(1,Math.sqrt(.999999)/Math.hypot(u,v));
 return [u*scale,v*scale];
}

export function buildSphereReferenceQueries({size,matrix,eye,viewDirection,lights,uvScale}){
 const world=new Matrix4().fromArray(matrix),orientation=Math.sign(world.determinant());
 if(!orientation)throw Error('The sphere transform must be invertible');
 const normalMatrix=new Matrix3().getNormalMatrix(world);
 const orthographicView=viewDirection&&new Vector3(...viewDirection);
 const batches=lights.map(light=>({light,queries:[],pixels:[],weights:[]}));
 let visibleTexels=0;
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const u=(x+.5)/size,v=(y+.5)/size;
  const {normal,tangent}=sphereReferenceFrame(u,v);
  const point=normal.clone().applyMatrix4(world);
  normal.applyMatrix3(normalMatrix).normalize();
  tangent.transformDirection(world);
  const bitangent=normal.clone().cross(tangent).normalize().multiplyScalar(orientation);
  const view=orthographicView??new Vector3(...eye).sub(point).normalize();
  if(normal.dot(view)<=0)continue;
  visibleTexels++;
  const [vx,vy]=hemisphereXY(view,tangent,bitangent);
  for(const batch of batches){
   const {light}=batch;
   const direction=new Vector3(...light.position);
   let attenuation=1;
   if(light.type!=='directional'){
    direction.sub(point);
    const squared=direction.lengthSq();
    if(squared===0)continue;
    attenuation=1/Math.max(.01,squared**(light.decay/2));
    if(light.distance>0)attenuation*=saturate(1-(Math.sqrt(squared)/light.distance)**4)**2;
   }
   direction.normalize();
   const cosine=normal.dot(direction);
   if(cosine<=0)continue;
   if(light.type==='spot'){
    const alignment=-direction.dot(new Vector3(...light.direction));
    const outer=Math.cos(light.angle),inner=Math.cos(light.angle*(1-light.penumbra));
    const t=inner>outer?saturate((alignment-outer)/(inner-outer)):Number(alignment>=outer);
    attenuation*=t*t*(3-2*t);
   }
   if(attenuation===0)continue;
   const [lx,ly]=hemisphereXY(direction,tangent,bitangent);
   batch.queries.push(fract(u*uvScale),fract(v*uvScale),vx,vy,lx,ly,0,0);
   batch.pixels.push(y*size+x);
   batch.weights.push(attenuation*cosine);
  }
 }
 return {visibleTexels,batches:batches.filter(b=>b.pixels.length)};
}

function readLights(scene){
 const lights=[];
 scene.traverseVisible(light=>{
  if(!light.isDirectionalLight&&!light.isPointLight&&!light.isSpotLight)return;
  const p=light.getWorldPosition(new Vector3());
  let spot={};
  if(light.isDirectionalLight)p.sub(light.target.getWorldPosition(new Vector3())).normalize();
  if(light.isSpotLight)spot={
   direction:light.target.getWorldPosition(new Vector3()).sub(p).normalize().toArray(),
   angle:light.angle,penumbra:light.penumbra,
  };
  lights.push({
   type:light.isDirectionalLight?'directional':light.isSpotLight?'spot':'point',
   position:p.toArray(),color:light.color.toArray().map(c=>c*light.intensity),
   distance:light.distance??0,decay:light.decay??2,...spot,
  });
 });
 return lights;
}

export async function loadSphereReference(url,sha256,signal){
 const response=await fetch(url,{signal});
 if(!response.ok)throw Error('Sphere source HTTP '+response.status);
 const bytes=await response.arrayBuffer();
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
 if(hash!==sha256)throw Error('Sphere source SHA-256 mismatch');
 const source=JSON.parse(new TextDecoder().decode(bytes));
 if(source.schema!=='kaminos.captured-ground-source.v1'||!Array.isArray(source.triangles)||!source.triangles.length||
    !Array.isArray(source.materials)||!source.materials.length||!Number.isFinite(source.config?.tileSize)||!(source.config.tileSize>0)||
    !Number.isFinite(source.referenceHeight))throw Error('Invalid captured sphere source');
 return source;
}

export function createSphereReference({host,session,mesh,url,sha256,settings,present,size=128,samples=4}){
 const {renderer,scene,camera}=host.scene.rendering();
 const texture=new DataTexture(new Float32Array(size*size*4),size,size,RGBAFormat,FloatType);
 texture.colorSpace=NoColorSpace;
 texture.wrapS=RepeatWrapping;
 texture.wrapT=ClampToEdgeWrapping;
 texture.minFilter=texture.magFilter=NearestFilter;
 texture.generateMipmaps=false;
 const material=new MeshBasicMaterial({map:texture});
 const waiting=new MeshBasicMaterial({color:0x5c5149});
 const controller=new AbortController();
 let engine,task,enabled=false,disposed=false,desired='',stableSince=0;
 let state={phase:'idle',size,samples,sha256};
 function setPhase(phase,presentation,extra={}){
  state={phase,size,samples,sha256,...extra};
  present(presentation);
 }
 function snapshot(){
  mesh.updateWorldMatrix(true,false);
  const view=camera.isOrthographicCamera
   ?{viewDirection:camera.getWorldDirection(new Vector3()).negate().toArray()}
   :{eye:camera.getWorldPosition(new Vector3()).toArray()};
  return {matrix:mesh.matrixWorld.toArray(),...view,lights:readLights(scene),...settings()};
 }
 async function render(frame,key){
  try{
   if(!engine){
    const source=await loadSphereReference(url,sha256,controller.signal);
    if(disposed)return;
    const device=renderer.backend.device;
    engine={
     capture:{tileSize:source.config.tileSize,referenceHeight:source.referenceHeight,resolution:frame.resolution,samples,seed:43},
     teacher:new SurfaceMaterialTeacher(device,{...source,lights:[],environment:0,bounces:3}),
    };
   }
   if(!enabled||disposed||key!==desired)return;
   const {visibleTexels,batches}=buildSphereReferenceQueries({size,...frame});
   const rgb=new Float32Array(size*size*4);
   for(let i=3;i<rgb.length;i+=4)rgb[i]=1;
   for(const {light,queries,pixels,weights} of batches){
    const values=await engine.teacher.evaluateMaterial(Float32Array.from(queries),{...engine.capture,resolution:frame.resolution});
    if(!enabled||disposed||key!==desired)return;
    for(let i=0;i<pixels.length;i++)for(let channel=0;channel<3;channel++)
     rgb[pixels[i]*4+channel]+=values[i*3+channel]*light.color[channel]*weights[i]*frame.gain;
   }
   if(!enabled||disposed||key!==desired||key!==JSON.stringify(snapshot()))return;
   texture.image.data.set(rgb);
   texture.needsUpdate=true;
   setPhase('ready',material,{visibleTexels,lightCount:batches.length});
  }catch(error){
   if(!disposed&&enabled&&key===desired)setPhase('failed',waiting,{failure:error.message});
  }
 }
 const stop=session.onFrame(()=>{
  if(!enabled||disposed||document.hidden)return;
  const frame=snapshot(),key=JSON.stringify(frame),now=performance.now();
  if(key!==desired){
   desired=key;stableSince=now;
   setPhase('waiting',waiting);
  }
  if(task||state.phase!=='waiting'||now-stableSince<160)return;
  setPhase('tracing',waiting);
  task=render(frame,key).finally(()=>{
   task=null;
   if(!disposed&&enabled&&state.phase==='tracing')setPhase('waiting',waiting);
  });
 });
 return {
  read:()=>({...state}),
  setEnabled(value){
   enabled=value;
   desired='';
   if(value)setPhase('waiting',waiting);
  },
  async dispose(){
   disposed=true;enabled=false;stop();controller.abort();
   await task;
   engine?.teacher.dispose();texture.dispose();material.dispose();waiting.dispose();
  },
 };
}
