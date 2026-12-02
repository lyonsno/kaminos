import * as THREE from '../lib/three.webgpu.js';
import {SurfaceTeacher} from '../surface-teacher.mjs';

export async function presentSurfaceIntegral({host,scene,source,scale,changed}){
 const renderer=host.scene.renderer(),device=renderer.backend.device;
 const camera=host.scene.viewportCamera();
 const session=await host.scene.open();
 const material=new THREE.MeshBasicNodeMaterial({depthTest:false,depthWrite:false});
 material.lights=false;
 const {textureLoad,screenUV,vec2,ivec2,vec4,positionGeometry}=THREE.TSL;
 material.vertexNode=vec4(positionGeometry.xy,0,1);
 const screen=new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
 screen.name='Worked earth transport presentation';
 screen.frustumCulled=false;
 screen.renderOrder=900;
 screen.raycast=()=>{};
 screen.visible=false;
 screen.userData.kaminosAODepthUnsupported=true;
 let texture,engine,stop,pending,failure=null,lightKey,completedSamples=0;

 function lights(){
  scene.updateMatrixWorld(true);
  const found=[];
  scene.traverseVisible(light=>{
   if(!light.isDirectionalLight&&!light.isPointLight&&!light.isSpotLight)return;
   if(!light.isDirectionalLight&&light.decay!==2)return;
   const p=light.getWorldPosition(new THREE.Vector3());
   if(light.isDirectionalLight)p.sub(light.target.getWorldPosition(new THREE.Vector3())).normalize();
   const spot=light.isSpotLight?{
    direction:light.target.getWorldPosition(new THREE.Vector3()).sub(p).normalize().toArray(),
    angle:light.angle,penumbra:light.penumbra,
   }:{};
   found.push({
    type:light.isDirectionalLight?'directional':light.isSpotLight?'spot':'point',
    position:p.toArray(),color:light.color.toArray().map(v=>v*light.intensity),...spot,
   });
  });
  return found;
 }
 function draw(){
  if(!camera.isPerspectiveCamera)throw Error('Integral inspection uses the perspective viewport');
  const sourceLights=lights(),key=JSON.stringify(sourceLights);
  if(!engine||key!==lightKey){
   const data={triangles:source.triangles,packed:source.packed,materials:source.materials,lights:sourceLights};
   if(engine)engine.setScene(data);
   else engine=new SurfaceTeacher(device,{...data,bounces:3,environment:.22});
   lightKey=key;
  }
  const size=renderer.getDrawingBufferSize(new THREE.Vector2());
  const width=Math.max(1,Math.round(size.x*scale)),height=Math.max(1,Math.round(size.y*scale));
  if(Math.max(width,height)>device.limits.maxTextureDimension2D)throw Error('Integral image exceeds GPU texture dimensions');
  camera.updateMatrixWorld(true);
  const viewProjection=new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements;
  engine.render({view:session.readView(),cameraFrame:{viewProjection,position:camera.getWorldPosition(new THREE.Vector3()).toArray()},width,height});
  if(!texture||texture.image.width!==width||texture.image.height!==height){
   texture?.dispose();
   texture=new THREE.StorageTexture(width,height);
   texture.type=THREE.FloatType;
   texture.minFilter=THREE.NearestFilter;
   texture.magFilter=THREE.NearestFilter;
   texture.generateMipmaps=false;
   texture.mipmapsAutoUpdate=false;
   material.colorNode=textureLoad(texture,ivec2(screenUV.mul(vec2(width,height)))).rgb;
   material.needsUpdate=true;
  }
  engine.publish(renderer,texture);
  screen.visible=true;
  session.redraw();
 }
 function onError(error){failure=error.message;changed();}
 const deviceError=event=>onError(event.error);
 function awaitSample(){
  const samples=engine.state().samples;
  pending=device.queue.onSubmittedWorkDone().then(()=>{
   const first=completedSamples===0;
   completedSamples=samples;
   if(first)changed();
  }).catch(onError).finally(()=>{pending=null;});
 }
 async function dispose(){
  stop?.();
  device.removeEventListener('uncapturederror',deviceError);
  await pending;
  engine?.dispose();
  texture?.dispose();
  await session.dispose();
 }
 try{
  device.addEventListener('uncapturederror',deviceError);
  await session.attach(screen,{owned:true,presentation:true});
  draw();
  awaitSample();
  stop=session.onFrame(()=>{
   if(pending||failure||document.hidden)return;
   try{
    draw();
    awaitSample();
   }catch(error){onError(error);}
  });
  return {read:()=>({effective:engine?.state(),completedSamples,failure}),dispose};
 }catch(error){
  const attached=Boolean(screen.parent);
  await dispose();
  if(!attached){screen.geometry.dispose();material.dispose();}
  throw error;
 }
}
