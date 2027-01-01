import * as THREE from '../lib/three.webgpu.js';
import {createSurfaceViewPair} from '../surface-view-pair.mjs';
import {mountSurfaceViewPair} from '../surface-view-pair-controls.mjs';
import {SurfaceTeacher} from '../surface-teacher.mjs';
import {prepareNavigationGeometry} from '../scene-navigation.mjs';

function checkedConfiguration(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||!Number.isFinite(value.scale)||value.scale<=0||!Number.isSafeInteger(value.bounces)||value.bounces<1||!Number.isFinite(value.environment)||value.environment<0||typeof value.reconstruction!=='boolean'||typeof value.paused!=='boolean'||typeof value.tracing!=='boolean')throw Error('Invalid teacher quality or transport setting');
 if('keyAngle' in value && (!Number.isFinite(value.keyAngle)||typeof value.studioLights!=='boolean'))throw Error('A finite key angle and a studio-light switch are required');
 return value;
}

export function surfaceTeacherExperiment({id,title,createSource,label,sourceURL,boundary,initialView,sourceControls,sourceToggles=[],sweepLight,onTeacherFrame,describeSource,defaultTracing=true,defaultMaterials,liveAppearance,readSchema='kaminos.surface-teacher-experiment.v1'}){return {
 id,title,
 async create({host,inputs={},record,updateInputs=()=>{}}){
  if(!inputs||typeof inputs!=='object'||Array.isArray(inputs))throw Error('Teacher inputs must be an object');
  let configuration=checkedConfiguration({scale:inputs.scale??.5,bounces:inputs.bounces??3,environment:inputs.environment??.15,reconstruction:inputs.reconstruction??true,paused:inputs.paused??false,tracing:inputs.tracing??defaultTracing,...(sweepLight?{keyAngle:inputs.keyAngle??25,studioLights:inputs.studioLights??false}:{})});
  let source=createSource(inputs.source),engine,texture,screenMaterial,screen,asset,stop;
  const session=await host.scene.open();let context;
  try{context=host.scene.rendering();const size=context.renderer.getDrawingBufferSize(new THREE.Vector2()),limit=context.renderer.backend.device.limits.maxTextureDimension2D;if(Math.round(size.x*configuration.scale)>limit||Math.round(size.y*configuration.scale)>limit)throw Error('Image scale exceeds active device capacity');}catch(error){await session.dispose();throw error;}
  const {renderer,scene,camera}=context;
  const sourceMaterials=(source.materials??defaultMaterials).map(m=>new THREE.MeshStandardMaterial({color:new THREE.Color(...m.color),roughness:m.roughness,metalness:m.metalness,side:THREE.DoubleSide,colorWrite:!configuration.tracing,depthWrite:true}));
  const root=new THREE.Mesh(new THREE.BufferGeometry(),sourceMaterials);root.name=label;root.castShadow=false;root.receiveShadow=false;
  const pair=createSurfaceViewPair({mesh:root,camera,readView:session.readView,setView:session.setView,isVisible:()=>root.visible && !!root.parent && host.scene.isVisible(asset.id)});
  let comparisonUI, comparisonDisplay, comparisonResult=null;
  const pairInputs=()=>({source:source.config,...configuration,view:session.readView(),viewPair:pair.read()});
  function comparisonOperation(kind,args) {
    comparisonResult=kind==='pick'?pair.pick(args):pair.show(args.side,args.degrees);
    comparisonUI?.sync(comparisonResult);
    updateInputs(pairInputs());record({kind:'surface.view-pair',recipe:pair.read(),effective:comparisonResult});
    return comparisonResult;
  }
  function mountComparison({root:parent,document,invoke},getInputs=pairInputs) {
    comparisonUI=mountSurfaceViewPair({parent,document,canvas:renderer.domElement,invoke,read:pair.read,
      setupLink(recipe){const url=new URL('/',document.location.href);url.searchParams.set('workspace','workbench');
        url.searchParams.set('experiment',id);url.searchParams.set('experiment_inputs',JSON.stringify({...getInputs(),viewPair:recipe}));return url.href;},
      observationState:pair.observationState,onFrame:cb=>session.onFrame(cb)});
    comparisonUI.sync(comparisonResult);
  }
  const showTeacherImage=()=>configuration.tracing && context.viewportShading?.()!=='wireframe';
  const presentationMode=()=>{root.material=(!configuration.tracing && liveAppearance)?liveAppearance.material:sourceMaterials;for(const material of sourceMaterials){if(material.colorWrite!==!configuration.tracing){material.colorWrite=!configuration.tracing;material.depthWrite=true;material.needsUpdate=true;}}if(screen)screen.visible=showTeacherImage();comparisonDisplay?.sync();};
  let geometryKey='',sceneKey='',failure=null,capturing=false,disposed=false,status,pending=null,fieldDocument;
  const fields=[];
  const syncControls=()=>{for(const {input,group,key}of fields){if(fieldDocument.activeElement===input&&input.type!=='checkbox')continue;const value=group==='source'?source.config[key]:configuration[key];if(input.type==='checkbox')input.checked=value;else input.value=String(value);}};
  const cameraFrame=()=>{camera.updateMatrixWorld(true);return {viewProjection:new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements,position:camera.getWorldPosition(new THREE.Vector3()).toArray()};};
  const gpuFailure=event=>{failure=event.error?.message??String(event.error);showStatus();};
  const replaceGeometry=()=>{
   // A live sheet can already own the indexed geometry. Its exact clipped
   // tracer faces are only needed when a trace is actually requested.
   if(liveAppearance?.geometry){
    if(root.geometry!==liveAppearance.geometry){root.geometry.dispose();root.geometry=liveAppearance.geometry;}
    geometryKey='';sceneKey='';
    return;
   }
   const positions=new Float32Array(source.triangles.flatMap(t=>[...t.a,...t.b,...t.c]));
   const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));let start=0;for(let i=1;i<=source.triangles.length;i++){if(i===source.triangles.length||source.triangles[i].materialIndex!==source.triangles[start].materialIndex){geometry.addGroup(start*3,(i-start)*3,source.triangles[start].materialIndex);start=i;}}liveAppearance?.attachAttributes(geometry,source);geometry.computeVertexNormals();geometry.computeBoundingSphere();const old=root.geometry;root.geometry=geometry;old.dispose();geometryKey='';sceneKey='';if(asset){host.scene.refreshPresentation(asset);void prepareNavigationGeometry(root);}
  };
  const nativeLights=()=>{
   const lights=[];scene.updateMatrixWorld(true);
   scene.traverseVisible(light=>{
    if(!light.isDirectionalLight&&!light.isPointLight&&!light.isSpotLight)return;
    const nativeId=light.userData.kaminosSceneLightId;if(nativeId&&!host.scene.isVisible(nativeId))return;
    if((light.isPointLight||light.isSpotLight)&&light.decay!==2)return;
    const p=new THREE.Vector3();light.getWorldPosition(p);
    if(light.isDirectionalLight){const target=new THREE.Vector3();light.target.getWorldPosition(target);p.sub(target).normalize();}
    let spot={};if(light.isSpotLight){const target=new THREE.Vector3();light.target.getWorldPosition(target);spot={direction:target.sub(p).normalize().toArray(),angle:light.angle,penumbra:light.penumbra};}
    lights.push({type:light.isSpotLight?'spot':light.isPointLight?'point':'directional',position:p.toArray(),color:light.color.toArray().map(v=>v*light.intensity),...spot});
   });return lights;
  };
  const syncScene=()=>{
   root.updateWorldMatrix(true,false);
   const lights=sweepLight && !configuration.studioLights?sweepLight(configuration.keyAngle,root):nativeLights();
   const materials=sourceMaterials.map((m,i)=>({color:m.color.toArray(),roughness:m.roughness,metalness:m.metalness,...(source.materials?.[i]?.grain?{grain:source.materials[i].grain}:{})}));
   const geometry=JSON.stringify([root.matrixWorld.elements,materials,root.visible,liveAppearance?.revision]);
   const next=JSON.stringify([root.matrixWorld.elements,materials,lights,root.visible]);
   if(geometry!==geometryKey){
    const v=p=>new THREE.Vector3(...p).applyMatrix4(root.matrixWorld).toArray();
    const normalMatrix=new THREE.Matrix3().getNormalMatrix(root.matrixWorld);
    const worldCorner=corner=>({...corner,normal:new THREE.Vector3(...corner.normal).applyNormalMatrix(normalMatrix).toArray()});
    const triangles=source.triangles.map(t=>({...t,a:v(t.a),b:v(t.b),c:v(t.c),...(t.finish?{finish:t.finish.map(worldCorner)}:{})}));
    if(!root.visible||!host.scene.isVisible(asset.id))throw Error('Teacher source is hidden; restore its visibility to capture');
    if(engine)engine.setScene({triangles,materials,lights});else engine=new SurfaceTeacher(renderer.backend.device,{triangles,materials,lights,...configuration});geometryKey=geometry;
   }else if(next!==sceneKey){engine.setLights(lights);}
   sceneKey=next;
   engine.setTransport(configuration);
  };
  const teacherScene=()=>{if(!sceneKey)return null;const [matrixWorld,materials,lights,visible]=JSON.parse(sceneKey);return {matrixWorld,materials,lights,visible};};
  const read=()=>({schema:readSchema,sourceSchema:source.schema,viewPair:pair.read(),objectId:asset?.id,source:source.config,teacherScene:teacherScene(),...(describeSource?{sourceSummary:describeSource(source.config,source)}:{}),configuration:{...configuration},effective:engine?.state()??null,view:session.readView(),cameraFrame:cameraFrame(),failure,capturing,display:'shared Kaminos scene and camera; native selection/gizmos',displaySourceVisible:!!root.parent&&host.scene.isVisible(asset?.id),presentationLighting:screenMaterial?.lights===false?'lighting bypassed':'unverified',navigationIndexReady:!!root.geometry.boundsTree,supportedLights:'native directional, inverse-square point and spot; constant environment',boundary,deviceOwnership:'borrowed'});
  const showStatus=()=>{if(status)status.textContent=failure?`Stopped: ${failure}`:capturing?'Capturing raw reference…':!configuration.tracing?'Native surface preview · path tracing off':`${configuration.paused?'Paused · ':''}${engine?.samples??0} samples · ${engine?.width??0} × ${engine?.height??0} · ${configuration.bounces} bounces`;};
  const render=({width,height,filter=configuration.reconstruction}={})=>{
   if(disposed)return;
   if(!camera.isPerspectiveCamera)throw Error('Grass teacher currently requires the shared perspective camera');
   const size=renderer.getDrawingBufferSize(new THREE.Vector2());
   width??=Math.max(1,Math.round(size.x*configuration.scale));height??=Math.max(1,Math.round(size.y*configuration.scale));
   syncScene();engine.render({view:session.readView(),cameraFrame:cameraFrame(),width,height,filter});
   if(!texture||texture.image.width!==width||texture.image.height!==height){
    texture?.dispose();texture=new THREE.StorageTexture(width,height);texture.type=THREE.FloatType;texture.format=THREE.RGBAFormat;texture.minFilter=THREE.NearestFilter;texture.magFilter=THREE.NearestFilter;texture.generateMipmaps=false;texture.mipmapsAutoUpdate=false;
    const {textureLoad,screenUV,vec2,ivec2}=THREE.TSL;screenMaterial.colorNode=textureLoad(texture,ivec2(screenUV.mul(vec2(width,height)))).rgb;screenMaterial.needsUpdate=true;
   }
   engine.publish(renderer,texture);session.redraw();showStatus();
  };
  try{
   renderer.backend.device.addEventListener('uncapturederror',gpuFailure);
   replaceGeometry();presentationMode();asset=await session.attach(root,{owned:true,metadata:{label:root.name,source:sourceURL,type:'experiment'}});
   screenMaterial=new THREE.MeshBasicNodeMaterial({depthTest:false,depthWrite:false});screenMaterial.lights=false;screenMaterial.vertexNode=THREE.TSL.vec4(THREE.TSL.positionGeometry.xy,0,1);
   screen=new THREE.Mesh(new THREE.PlaneGeometry(2,2),screenMaterial);screen.name='Surface teacher presentation';screen.frustumCulled=false;screen.renderOrder=900;screen.raycast=()=>{};screen.userData.kaminosSurfaceTeacherPresentation=true;screen.userData.kaminosAODepthUnsupported=true;
   await session.attach(screen,{owned:true,presentation:true,metadata:{source:'surface-teacher-presentation'}});
   comparisonDisplay=await liveAppearance?.mountComparisonDisplay?.({renderer,root,screen,session,asset});
   presentationMode();
   session.setView(inputs.view??initialView);
   if(inputs.viewPair)comparisonResult=pair.restore(inputs.viewPair,{resumeView:inputs.resumeInspection?inputs.view:undefined});
   stop=session.onFrame(()=>{
    const visible=!!root.parent&&root.visible&&host.scene.isVisible(asset.id)&&camera.isPerspectiveCamera;
    if(!visible){screen.visible=false;onTeacherFrame?.(null);return;}
    screen.visible=showTeacherImage();
    if(!screen.visible||failure){onTeacherFrame?.(null,{preview:!configuration.tracing&&context.viewportShading?.()!=='wireframe'&&!failure});return;}
    if(configuration.paused||capturing||document.hidden||pending||comparisonDisplay?.deferTrace?.())return;
    try{render();onTeacherFrame?.({engine,camera,root,canvas:renderer.domElement,presentation:renderer.backend.get(texture).texture});pending=engine.device.queue.onSubmittedWorkDone().catch(error=>{failure=error.message;showStatus();}).finally(()=>{pending=null;});}catch(error){failure=error.message;showStatus();}
   });
   const operations={
    pickViewPair:args=>comparisonOperation('pick',args),
    showViewPair:args=>comparisonOperation('show',args),
    redraw(){session.redraw();},
    frame(){return session.setView(initialView);},
    setView(view){return session.setView(view);},
    async source(values){const next=createSource({...source.config,...values});await pending;source=next;replaceGeometry();pair.clear();comparisonResult=null;comparisonUI?.sync(null);if(configuration.tracing)syncScene();failure=null;syncControls();updateInputs(pairInputs());session.redraw();record({kind:'surface-teacher.source',phase:'applied',effective:source.config});return read();},
    async configure(values){
     const next=checkedConfiguration({...configuration,...values}),size=renderer.getDrawingBufferSize(new THREE.Vector2());if(Math.round(size.x*next.scale)>renderer.backend.device.limits.maxTextureDimension2D||Math.round(size.y*next.scale)>renderer.backend.device.limits.maxTextureDimension2D)throw Error('Image scale exceeds active device capacity');
     await pending;configuration=next;presentationMode();
     // A comparison may transiently have no traceable geometry. Keep its
     // requested light and mode, then synchronize on the next visible frame.
     if(configuration.tracing&&!comparisonDisplay?.deferTrace?.())syncScene();
     failure=null;syncControls();updateInputs(pairInputs());session.redraw();record({kind:'surface-teacher.configuration',phase:'applied',effective:{...configuration}});showStatus();return read();
    },
    async capture({width,height,samples}={}){
     if(capturing)throw Error('A teacher capture is already active');if(![width,height,samples].every(v=>Number.isSafeInteger(v)&&v>0))throw Error('Explicit positive capture width, height and samples required');
     capturing=true;showStatus();const view=JSON.stringify([session.readView(),cameraFrame()]),sourceIdentity=JSON.stringify(source.config);let result;
     try{
      await pending;syncScene();const capturedSceneKey=sceneKey,transport=JSON.stringify([configuration.environment,configuration.bounces]);engine.resize(width,height);engine.reset('raw reference capture');
      for(let i=0;i<samples;i++){
       if(disposed||JSON.stringify([session.readView(),cameraFrame()])!==view||JSON.stringify(source.config)!==sourceIdentity)throw Error('Source or camera changed during raw capture');
       syncScene();if(sceneKey!==capturedSceneKey||JSON.stringify([configuration.environment,configuration.bounces])!==transport)throw Error('Geometry, lighting or transport changed during raw capture');
       render({width,height,filter:false});await engine.device.queue.onSubmittedWorkDone();
       if(failure)throw Error(failure);
       // A capture is an explicit held operation; yield so UI changes can cancel it.
       await new Promise(resolve=>setTimeout(resolve,0));
      }
      const pixels=await engine.readLinear();result={...read(),width,height,samples,pixels:Array.from(pixels)};return result;
     }finally{capturing=false;if(configuration.tracing&&!disposed&&!failure&&root.parent&&host.scene.isVisible(asset.id)){try{render();}catch(error){failure=error.message;}}showStatus();session.redraw();}
    },
    async firstHits({rays}){syncScene();return engine.firstHits(rays);},
    async query({rays,sample=0}){syncScene();return engine.evaluate(rays,{sample});},
   };
   return {read,operations,mountComparison,mount({root:panel,document,invoke}){fieldDocument=document;
    const controls=[...(sweepLight?[['Key angle (°)','configure','keyAngle',1]]:[]),...sourceControls,['Path bounces','configure','bounces',1,1],['Environment radiance','configure','environment',.02,0],['Resolution scale','configure','scale',.005,.000001]];
    const drags=[];for(const [label,op,key,step,min]of controls){const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');grip.textContent=label+' ';input.type='number';input.step='any';if(min!==undefined)input.min=String(min);input.value=String((op==='source'?source.config:configuration)[key]);input.className='transform-input';input.setAttribute('aria-label',label);input.addEventListener('input',()=>{if(input.value.trim()&&input.validity.valid)invoke(op,{[key]:Number(input.value)}).catch(error=>{status.textContent=error.message;});});input.addEventListener('blur',syncControls);fields.push({input,group:op==='source'?'source':'configuration',key});row.append(grip,input);panel.append(row);drags.push(host.controls.installNumberDrag({input,grip,step}));}
    for(const [label,key]of [...(sweepLight?[['Use studio lights','studioLights']]:[]),['Path-traced preview','tracing'],['Reconstruction','reconstruction'],['Pause tracing','paused']]){const row=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=configuration[key];input.onchange=()=>invoke('configure',{[key]:input.checked}).catch(error=>{status.textContent=error.message;syncControls();});fields.push({input,group:'configuration',key});row.append(input,label);panel.append(row);}
    for(const [label,key] of sourceToggles){const row=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=source.config[key];input.onchange=()=>invoke('source',{[key]:input.checked}).catch(error=>{status.textContent=error.message;syncControls();});fields.push({input,group:'source',key});row.append(input,label);panel.append(row);}
    const frame=document.createElement('button');frame.textContent='Frame source';frame.onclick=()=>invoke('frame').catch(error=>{status.textContent=error.message;});status=document.createElement('p');status.setAttribute('role','status');
    const note=document.createElement('p');note.textContent='Frozen explicit geometry with real visibility and surface bounces. Orbit and use native selection and scene lights. Reconstruction off shows the raw accumulated estimate. '+boundary;
    panel.append(frame,status,note);mountComparison({root:panel,document,invoke});showStatus();this.drags=drags;
   },async dispose(){disposed=true;comparisonDisplay?.dispose();comparisonUI?.dispose();stop?.();renderer.backend.device.removeEventListener('uncapturederror',gpuFailure);for(const drag of this.drags??[])drag?.dispose?.();engine?.dispose();texture?.dispose();await session.dispose();if(liveAppearance)for(const m of sourceMaterials)m.dispose();}};
  }catch(error){disposed=true;comparisonDisplay?.dispose();stop?.();renderer.backend.device.removeEventListener('uncapturederror',gpuFailure);engine?.dispose();texture?.dispose();try{await session.dispose();}catch(cleanup){throw new AggregateError([error,cleanup],`Grass setup: ${error.message}; cleanup: ${cleanup.message}`);}throw error;}
 }
};}
