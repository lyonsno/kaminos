import {Group,Mesh,PlaneGeometry,SphereGeometry,DirectionalLight,MeshPhysicalNodeMaterial,DoubleSide,TSL} from '../lib/three.webgpu.js';
import {loadRglMaterial} from '../rgl-measured-material.mjs';
import {silkDefaults,silkSettings} from '../measured-silk-controls.mjs';

class DirectPhysical extends MeshPhysicalNodeMaterial{
 setupEnvironment(){return null;}
 setupLightingModel(builder){const model=super.setupLightingModel(builder);model.indirect=()=>{};return model;}
}
export default {
 id:'measured-silk',title:'Two-color silk: measured versus PBR',
 async create({host,inputs,record,updateInputs}){
  let settings=silkSettings(inputs);const sourceInput=inputs.source;
  if(!sourceInput?.url||!sourceInput.sha256)throw Error('Supply the measured source URL and SHA-256');
  if(!host.scene.renderer().backend.isWebGPUBackend)throw Error('Measured silk requires WebGPU');
  const source=await loadRglMaterial(sourceInput.url,sourceInput.sha256);
  const pbr=new DirectPhysical();pbr.side=DoubleSide;pbr.name='Conventional anisotropic GGX + sheen + clearcoat';
  let session;try{session=await host.scene.open();}catch(error){source.dispose();pbr.dispose();throw error;}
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
  const fixtureLights=TSL.lights([light]);source.material.lightsNode=fixtureLights;pbr.lightsNode=fixtureLights;
  const studio=globalThis.kaminosArrivalLighting,priorStudio=studio?.read().studioLightsEnabled;
  const priorGI=host.rendering.readGI(),priorReflections=host.rendering.readReflections();
  let receipt,lightReceipt,stop=()=>{},sync=()=>{},closed=false;
  function setLight(){
   const az=settings.lightAzimuth*Math.PI/180,t=settings.lightPolar*Math.PI/180;
   light.position.set(5*Math.sin(t)*Math.cos(az),centerY+5*Math.sin(t)*Math.sin(az),5*Math.cos(t));rig.updateMatrixWorld(true);
  }
  function apply(){
   const a=settings.angle*Math.PI/180;source.angle.value=a;
   const oldFeatures=[pbr.anisotropy>0,pbr.sheen>0,pbr.clearcoat>0];
   for(const [key,value] of Object.entries(settings.pbr))if(typeof value==='string')pbr[key].set(value);else pbr[key]=value;
   pbr.anisotropyRotation=a;
   if([pbr.anisotropy>0,pbr.sheen>0,pbr.clearcoat>0].some((x,i)=>x!==oldFeatures[i]))pbr.needsUpdate=true;
   const geometry=settings.carrier==='fold'?fold:sphere;measured.geometry=conventional.geometry=geometry;
   const split=settings.mode==='split';measured.position.x=split?-1.25:0;conventional.position.x=split?1.25:0;
   measured.visible=settings.mode!=='pbr';conventional.visible=settings.mode!=='source';
   setLight();session.redraw();sync();
  }
  const read=()=>({effective:structuredClone(settings),source:{...sourceInput,response:'f_r*cos(theta_incoming)',description:source.description,evaluator:'RGL adaptive measured RGB evaluator; no neural network'},
   conventional:{model:'Three MeshPhysicalNodeMaterial; anisotropic GGX, colored sheen and optional clearcoat',status:'editable initial control, not a certified best fit'},
   lighting:{type:'one white directional light',scope:'comparison materials explicitly bind the fixture light',fixtureLightIds:fixtureLights.getLights().map(x=>x.uuid),intensity:light.intensity,indirect:false,gi:host.rendering.readGI(),reflections:host.rendering.readReflections()},
   registration:{carrier:receipt?.id,light:lightReceipt?.id},placement:{groundY,centerY},view:session.readView()});
  const commit=patch=>{settings=silkSettings({...settings,...patch,pbr:{...settings.pbr,...patch.pbr}});apply();updateInputs({...settings,source:sourceInput});const state=read();record({kind:'measured-silk.settings',phase:'applied',effective:state});return state;};
  const dispose=async()=>{
   if(closed)return;closed=true;stop();
   try{await session.dispose();}finally{fold.dispose();sphere.dispose();pbr.dispose();source.dispose();host.rendering.gi(priorGI);host.rendering.reflections(priorReflections);if(priorStudio!==undefined)studio.setStudioLights(priorStudio);}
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
    select('Comparison','mode',[['split','Measured left / PBR right'],['source','Measured — same centered view'],['pbr','PBR — same centered view']]);
    select('Carrier','carrier',[['fold','Folded sheet'],['sphere','Sphere']]);
    const number=(label,key,min,max,step,pbrField=false)=>{
     const row=document.createElement('label'),grip=document.createElement('span'),control=document.createElement('input');grip.textContent=label+' ';control.type='number';control.min=min;control.max=max;control.step='any';control.className='transform-input';control.setAttribute('aria-label',label);
     control.oninput=()=>{if(control.value.trim()&&Number.isFinite(control.valueAsNumber))changed(pbrField?{pbr:{[key]:control.valueAsNumber}}:{[key]:control.valueAsNumber});};control.onblur=()=>sync();row.append(grip,control);panel.append(row);host.controls.installNumberDrag({input:control,grip,step});fields.push(()=>{if(document.activeElement!==control)control.value=String((pbrField?settings.pbr:settings)[key]);});
    };
    number('Weave direction °','angle',-360,360,1);number('White light azimuth °','lightAzimuth',-360,360,1);number('White light polar °','lightPolar',0,89,.5);
    const play=document.createElement('button');play.type='button';play.onclick=()=>changed({playing:!settings.playing});panel.append(play);
    const note=document.createElement('p');note.textContent='Rotate the weave or white light and watch which hue dominates. The measured sample is spatially averaged: this comparison tests angular optics.';panel.append(note);
    const heading=document.createElement('h3');heading.textContent='Conventional material';panel.append(heading);
    for(const key of Object.keys(silkDefaults.pbr)){
     if(typeof silkDefaults.pbr[key]==='string'){
      const row=document.createElement('label');row.textContent=key+' ';const control=document.createElement('input');control.type='color';control.setAttribute('aria-label','PBR '+key);control.oninput=()=>changed({pbr:{[key]:control.value}});row.append(control);panel.append(row);fields.push(()=>control.value=settings.pbr[key]);
     }else number('PBR '+key,key,0,1,.01,true);
    }
    const status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
    sync=()=>{for(const f of fields)f();play.textContent=settings.playing?'Pause white-light sweep':'Sweep white light';status.textContent='PBR starts from an editable control, not an optimized fit. Toggle the centered view for an exact camera comparison.';};sync();
   }
  };
 }
};
