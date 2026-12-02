import {Group,Mesh,PlaneGeometry,SphereGeometry,MeshBasicNodeMaterial,DirectionalLight,MeshPhysicalNodeMaterial,DoubleSide,Vector3,Quaternion,TSL} from '../lib/three.webgpu.js';
import {loadRglMaterial,rotateWeave} from '../rgl-measured-material.mjs';
import {silkDefaults,silkSettings} from '../measured-silk-controls.mjs';

import {loadNeuralAppearanceBundle} from '../neural-appearance-bundle.mjs';
import {buildNeuralAppearanceWGSL} from '../neural-appearance.mjs';
import {createLocalResponseMaterial} from '../fitted-reflectance-material.mjs';
import {galleryPole,silkRoomLights} from '../measured-silk-room.mjs';

class DirectPhysical extends MeshPhysicalNodeMaterial{
 setupEnvironment(){return null;}
 setupLightingModel(builder){const model=super.setupLightingModel(builder);model.indirect=()=>{};return model;}
}
// The measured sample is spatially uniform. On this smooth, tessellated sphere,
// evaluate the fixed room per vertex as the camera moves and interpolate radiance.
function roomSphereMaterial(source){
 const {attribute,modelWorldMatrix,modelNormalMatrix,positionWorld,cameraPosition,vec3,vec4,mat3,Fn,varying}=TSL;
 const radiance=Fn(()=>{
  const n=modelNormalMatrix.mul(attribute('normal','vec3')).normalize().toVar();
  const tangent=attribute('tangent','vec4');
  const t=modelWorldMatrix.mul(vec4(tangent.xyz,0)).xyz.normalize().toVar();
  const b=n.cross(t).mul(tangent.w).normalize();
  const basis=mat3(t,b,n).toVar(),v=cameraPosition.sub(positionWorld).normalize().mul(basis).normalize().toVar();
  const total=vec3(0).toVar();
  for(const [d,rgb] of silkRoomLights)total.addAssign(source.angularResponse(v,vec3(...d).mul(basis).normalize()).mul(vec3(...rgb)));
  return total;
 });
 const material=new MeshBasicNodeMaterial();material.name='Measured silk in fitted room';
 material.fragmentNode=vec4(varying(radiance(),'silkRoomRadiance'),1);
 return material;
}
// The source is spatially uniform. Embed its fitted constant latent in the
// ordinary generated decoder so the same angular call works in either stage.
async function loadFittedSilk(checkpoint,teacherSha,angle){
 const bundle=await loadNeuralAppearanceBundle(checkpoint.url,checkpoint);
 if(bundle.provenance?.teacherSha256!==teacherSha)throw Error('Silk checkpoint teacher differs from the measured source');
 if(bundle.levels.length!==1||bundle.levels[0].width!==1||bundle.levels[0].height!==1)throw Error('Spatially uniform silk checkpoint required');
 const z=bundle.levels[0].data;
 const decoder=TSL.wgsl(buildNeuralAppearanceWGSL(bundle.decoder));
 const evaluate=TSL.wgslFn(`fn fittedSilkResponse(v:vec3<f32>,l:vec3<f32>)->vec3<f32>{
  let z=array<f32,${z.length}>(${Array.from(z,x=>x.toExponential(9)).join(',')});
  return neuralAppearanceEvaluate(z,v,l);
 }`,[decoder]);
 const angularResponse=(view,light)=>evaluate(rotateWeave(view,angle),rotateWeave(light,angle));
 const fit=createLocalResponseMaterial('Fitted sari silk',(_uv,_dx,_dy,v,l)=>angularResponse(v,l));
 return {...fit,angularResponse,bundle};
}
export default {
 id:'measured-silk',title:'Two-color silk: measured versus PBR',
 async create({host,inputs,record,updateInputs}){
  let settings=silkSettings(inputs);const sourceInput=inputs.source;
  if(!sourceInput?.url||!sourceInput.sha256)throw Error('Supply the measured source URL and SHA-256');
  if(!host.scene.renderer().backend.isWebGPUBackend)throw Error('Measured silk requires WebGPU');
  if(settings.mode==='learned'&&!inputs.checkpoint)throw Error('Silk checkpoint required');
  const source=await loadRglMaterial(sourceInput.url,sourceInput.sha256);
  const pbr=new DirectPhysical();pbr.side=DoubleSide;pbr.name='Conventional anisotropic GGX + sheen + clearcoat';
  let learned,session;
  try{
   if(inputs.checkpoint)learned=await loadFittedSilk(inputs.checkpoint,sourceInput.sha256,source.angle);
   session=await host.scene.open();
  }catch(error){learned?.dispose();source.dispose();pbr.dispose();throw error;}
  const roomSphere=roomSphereMaterial(source),learnedSphere=learned&&roomSphereMaterial(learned);
  if(learnedSphere)learnedSphere.name='Fitted silk in gallery room';
  const groundY=host.scene.ground?.().height??0,centerY=groundY+1.25;
  const root=new Group();root.name='Measured silk comparison';root.position.y=centerY;
  const fold=new PlaneGeometry(2.2,2.2,96,96),position=fold.getAttribute('position');
  for(let i=0;i<position.count;i++){
   const x=position.getX(i),y=position.getY(i);position.setZ(i,.17*Math.sin(x*7)+.045*Math.sin(y*4+x*2));
  }
  fold.computeVertexNormals();fold.computeTangents();
  const sphere=new SphereGeometry(.95,80,48);sphere.computeTangents();
  const measured=new Mesh(fold,source.material),conventional=new Mesh(fold,pbr);
  measured.name='Measured sari silk';conventional.name='Conventional PBR control';root.add(measured,conventional);
  const rig=new Group(),light=new DirectionalLight(0xffffff,3);rig.name='White comparison light';rig.add(light,light.target);
  light.target.position.y=centerY;
  const fixtureLights=TSL.lights([light]);
  const roomLights=TSL.lights(silkRoomLights.map(([direction,rgb])=>{
   const lamp=new DirectionalLight(0xffffff,1);
   lamp.color.setRGB(...rgb);lamp.position.set(...direction);
   // These lights belong only to the two comparison materials. Keep the rig
   // in world space and leave both the editor floor and other objects alone.
   lamp.updateMatrixWorld();lamp.target.updateMatrixWorld();
   return lamp;
  }));
  const tiltedPole=new Quaternion().setFromUnitVectors(new Vector3(0,1,0),new Vector3(...galleryPole).normalize());
  const studio=globalThis.kaminosArrivalLighting,priorStudio=studio?.read().studioLightsEnabled;
  const priorGI=host.rendering.readGI(),priorReflections=host.rendering.readReflections();
  let releaseDisplay=null,receipt,lightReceipt,stop=()=>{},sync=()=>{},closed=false;
  function setLight(){
   const az=settings.lightAzimuth*Math.PI/180,t=settings.lightPolar*Math.PI/180;
   light.position.set(5*Math.sin(t)*Math.cos(az),centerY+5*Math.sin(t)*Math.sin(az),5*Math.cos(t));rig.updateMatrixWorld(true);
  }
  function apply(){
   const room=settings.lighting==='room',activeLights=room?roomLights:fixtureLights;
   if(room&&!releaseDisplay)releaseDisplay=host.rendering.borrowLinearDisplay();
   if(!room&&releaseDisplay){releaseDisplay();releaseDisplay=null;}
   light.visible=!room;
   for(const material of [source.material,pbr,learned?.material].filter(Boolean)){
    if(material.lightsNode!==activeLights){
     material.lightsNode=activeLights;material.toneMapped=!room;material.needsUpdate=true;
    }
   }
   const a=settings.angle*Math.PI/180;source.angle.value=a;
   const oldFeatures=[pbr.anisotropy>0,pbr.sheen>0,pbr.clearcoat>0];
   for(const [key,value] of Object.entries(settings.pbr))if(typeof value==='string')pbr[key].set(value);else pbr[key]=value;
   pbr.anisotropyRotation=a;
   if([pbr.anisotropy>0,pbr.sheen>0,pbr.clearcoat>0].some((x,i)=>x!==oldFeatures[i]))pbr.needsUpdate=true;
   const geometry=settings.carrier==='fold'?fold:sphere;measured.geometry=conventional.geometry=geometry;
   if(settings.carrier==='sphere'&&settings.spherePole==='gallery')measured.quaternion.copy(tiltedPole);
   else measured.quaternion.identity();
   conventional.quaternion.copy(measured.quaternion);
   const fitted=settings.mode==='learned',vertexLit=room&&settings.carrier==='sphere';
   measured.material=fitted?(vertexLit?learnedSphere:learned.material):(vertexLit?roomSphere:source.material);
   measured.name=fitted?'Fitted sari silk':'Measured sari silk';
   const split=settings.mode==='split';measured.position.x=split?-1.25:0;conventional.position.x=split?1.25:0;
   measured.visible=settings.mode!=='pbr';conventional.visible=split||settings.mode==='pbr';
   setLight();session.redraw();sync();
  }
  const read=()=>({effective:structuredClone(settings),source:{...sourceInput,response:'f_r*cos(theta_incoming)',description:source.description,evaluator:'RGL adaptive measured RGB evaluator; no neural network'},
   checkpoint:learned?{...learned.bundle.source,teacherSha256:learned.bundle.provenance.teacherSha256,step:learned.bundle.provenance.step,active:settings.mode==='learned'}:null,
   conventional:{model:'Three MeshPhysicalNodeMaterial; anisotropic GGX, colored sheen and optional clearcoat',status:'editable initial control, not a certified best fit'},
   lighting:{type:settings.lighting==='room'?'fitted room':'one white directional light',scope:'explicit material lights',measuredEvaluation:(measured.material===roomSphere||measured.material===learnedSphere)?'per-vertex angular response':'per-fragment angular response',fixtureLightIds:source.material.lightsNode.getLights().map(x=>x.uuid),intensity:settings.lighting==='room'?null:light.intensity,indirect:false,gi:host.rendering.readGI(),reflections:host.rendering.readReflections()},
   registration:{carrier:receipt?.id,light:lightReceipt?.id},placement:{groundY,centerY},view:session.readView()});
  const commit=patch=>{if(patch.mode==='learned'&&!learned)throw Error('Silk checkpoint required');settings=silkSettings({...settings,...patch,pbr:{...settings.pbr,...patch.pbr}});apply();updateInputs({...settings,source:sourceInput});const state=read();record({kind:'measured-silk.settings',phase:'applied',effective:state});return state;};
  const dispose=async()=>{
   if(closed)return;closed=true;stop();
   releaseDisplay?.();releaseDisplay=null;
   try{await session.dispose();}finally{fold.dispose();sphere.dispose();pbr.dispose();roomSphere.dispose();learnedSphere?.dispose();learned?.dispose();source.dispose();host.rendering.gi(priorGI);host.rendering.reflections(priorReflections);if(priorStudio!==undefined)studio.setStudioLights(priorStudio);}
  };
  try{
   receipt=await session.attach(root,{owned:true,metadata:{label:root.name,type:'experiment',source:sourceInput.url}});
   lightReceipt=await session.attach(rig,{owned:true,metadata:{label:rig.name,type:'experiment',source:'fixture:white-directional-light'}});
   host.rendering.gi({...priorGI,mode:'gtao'});host.rendering.reflections({...priorReflections,enabled:false});if(priorStudio!==undefined)studio.setStudioLights(false);
   session.setView(inputs.view??{position:[0,centerY+.15,7.8],target:[0,centerY,0]});apply();
   stop=session.onFrame(({deltaSeconds})=>{if(!settings.playing)return;settings.lightAzimuth=(settings.lightAzimuth+deltaSeconds*18)%360;setLight();session.redraw();});
  }catch(error){await dispose();throw error;}
  return {read,operations:{setSettings:commit,setView:view=>session.setView(view)},dispose,
   mount({root:panel,document,invoke}){
    const fields=[];const changed=patch=>invoke('setSettings',patch).catch(e=>{status.textContent=e.message;sync();});
    const select=(label,key,choices)=>{const row=document.createElement('label');row.textContent=label+' ';const control=document.createElement('select');for(const [value,text] of choices){const option=document.createElement('option');option.value=value;option.textContent=text;control.append(option);}control.setAttribute('aria-label',label);control.onchange=()=>changed({[key]:control.value});row.append(control);panel.append(row);fields.push(()=>control.value=settings[key]);};
    select('Comparison','mode',[['split','Measured left / PBR right'],['source','Measured — same centered view'],['pbr','PBR — same centered view'],...(learned?[['learned','Our trained silk — same centered view']]:[])]);
    select('Carrier','carrier',[['fold','Folded sheet'],['sphere','Sphere']]);
    select('Lighting','lighting',[['single','White directional light'],['room','Fitted gallery room']]);
    select('Sphere weave pole','spherePole',[['upright','Upright'],['gallery','Tilt toward gallery view']]);
    const number=(label,key,min,max,step,pbrField=false)=>{
     const row=document.createElement('label'),grip=document.createElement('span'),control=document.createElement('input');grip.textContent=label+' ';control.type='number';control.min=min;control.max=max;control.step='any';control.className='transform-input';control.setAttribute('aria-label',label);
     control.oninput=()=>{if(control.value.trim()&&Number.isFinite(control.valueAsNumber))changed(pbrField?{pbr:{[key]:control.valueAsNumber}}:{[key]:control.valueAsNumber});};control.onblur=()=>sync();row.append(grip,control);panel.append(row);if(key==='lightPolar'||key==='lightAzimuth')fields.push(()=>control.disabled=settings.lighting==='room');host.controls.installNumberDrag({input:control,grip,step});fields.push(()=>{if(document.activeElement!==control)control.value=String((pbrField?settings.pbr:settings)[key]);});
    };
    number('Weave direction °','angle',-360,360,1);number('White light azimuth °','lightAzimuth',-360,360,1);number('White light polar °','lightPolar',0,89,.5);
    const play=document.createElement('button');play.type='button';play.onclick=()=>changed({playing:!settings.playing});panel.append(play);
    const note=document.createElement('p');note.textContent='Orbit or rotate the weave to see the color change. The gallery room approximates the lighting in the published render.';panel.append(note);
    const heading=document.createElement('h3');heading.textContent='Conventional material';panel.append(heading);
    for(const key of Object.keys(silkDefaults.pbr)){
     if(typeof silkDefaults.pbr[key]==='string'){
      const row=document.createElement('label');row.textContent=key+' ';const control=document.createElement('input');control.type='color';control.setAttribute('aria-label','PBR '+key);control.oninput=()=>changed({pbr:{[key]:control.value}});row.append(control);panel.append(row);fields.push(()=>control.value=settings.pbr[key]);
     }else number('PBR '+key,key,0,1,.01,true);
    }
    const status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
    sync=()=>{for(const f of fields)f();play.disabled=settings.lighting==='room';play.textContent=settings.playing?'Pause white-light sweep':'Sweep white light';status.textContent='PBR starts from an editable control, not an optimized fit. Toggle the centered view for an exact camera comparison.';};sync();
   }
  };
 }
};
