export {authoredSourceRegions} from './scene-source-regions.mjs';
import * as THREE from '../lib/three.webgpu.js';
import {cloneSceneRadianceMaterial,sceneRadianceSourceMaterial} from './scene-radiance.mjs';
import {materialProgramSource} from './scene-material-recipes.mjs';
import {createFireLightFieldShadow,renderFireShadowBatch} from './fire-light-field-shadow.mjs';
import {createLocalSceneVisibility} from './scene-local-visibility.mjs';
import {createVolumeGather,volumeGatherPlan,lightingDirections} from './scene-volume-gather.mjs';
import {createPointRegions} from './scene-point-regions.mjs';
import {validateSceneSourceTransform,sceneSourceDomain,sceneLightingDomain,sceneLightGridDimensions,sceneLightGridWidthStep} from './scene-volume-source.mjs';
import {deriveSourceGuide} from './scene-source-guide.mjs';
import {validateSourceSoftness} from './scene-source-softening.mjs';
import {validateShadowSampling,validateShadowComparison,shadowGrainNode} from './fire-shadow-sampling.mjs';
import {validateSourceQuadrature,validateSourceEvaluationBudget,sourceEvaluationCount} from './fire-source-quadrature.mjs';
import {validateRuntimeShadowQuality as validateShadowQuality} from './fire-shadow-quality.mjs';
import {createFireShadowCasters} from './fire-shadow-casters.mjs';
import {createFireSmokeShadow,smokeShadowPlan,validateSmokeAngularFilter,smokeShadowWork} from './fire-smoke-shadow.mjs';
import {createSceneSmokeEnvironment,validateSmokeEnvironmentBlur} from './scene-smoke-environment.mjs';
import {validateShadowMediumResolution} from './scene-shadow-medium.mjs';
import {collectSceneSmokeLights} from './scene-smoke-lights.mjs';
import {createExteriorSmokeLight} from './scene-exterior-light.mjs';
import {createSceneLightingCadence} from './scene-lighting-cadence.mjs';
import {SCENE_SOURCE_GRID} from './volume-emissive-transport.mjs';

let nextAppearanceEdit=0;

// Opt-in prototype. Smoke retains distributed transport. Surfaces consume a
// live GPU reduction of that same source, with independent raster visibility.
export function mountDistributedSceneRadiance({renderer,scene,prototype,device,directions=24,volumeGrid=16,smokeRefinement=4,pointCount=4,pointSampling='all',pointEvaluationBudget=0,surfaceEnabled=true,smokeShadowSteps=0,smokeShadowResolution=16,smokeShadowFilter=false,smokeShadowFilterAngle=null,smokeShadowFilterTaps=3,smokeShadowMediumResolution=0,shadowEdgeFilter=false,shadowComparison={},shadowResolution=256,shadowSoftness=0,shadowSampling='fixed',blockerSamples=9,filterSamples=16,getSourceGuide=null,getSourceRegions=null,smokeEnvironmentBlur=0,onStatus=()=>{},createShadow=createFireLightFieldShadow,rebuild=null,surfaceLighting=null,giProxies=null}) {
  if(smokeShadowFilterAngle===null)smokeShadowFilterAngle=Math.atan(2/smokeShadowResolution)*180/Math.PI;
  validateSmokeAngularFilter({angleDegrees:smokeShadowFilterAngle,tapsPerAxis:smokeShadowFilterTaps});
  validateShadowMediumResolution(smokeShadowMediumResolution);
  if(typeof smokeShadowFilter!=='boolean')throw Error('smoke shadow filter must be boolean');
  if(typeof shadowEdgeFilter!=='boolean')throw Error('shadow edge filter must be boolean');
  if(typeof surfaceEnabled!=='boolean')throw Error('surface lighting enabled must be boolean');
  validateShadowQuality({resolution:shadowResolution,blockerSamples,filterSamples},device.limits);
  if(!Number.isFinite(shadowSoftness)||shadowSoftness<0)throw Error('shadow softness must be finite and nonnegative');
  validateShadowSampling(shadowSampling);
  validateSourceQuadrature(pointCount,pointSampling);
  validateSourceEvaluationBudget(pointEvaluationBudget);
  const validateSmoke=(steps,resolution,count=pointCount)=>{
    if(!Number.isSafeInteger(steps)||steps<0)throw Error('smoke shadow steps must be a nonnegative integer');
    smokeShadowPlan({steps:Math.max(1,steps),resolution,count},device.limits);
  };
  validateSmoke(smokeShadowSteps,smokeShadowResolution);
  const smokeEnvironment=createSceneSmokeEnvironment({renderer,scene,device,blur:smokeEnvironmentBlur,beforeReplace:()=>prototype.setSceneEnvironmentTexture?.(null,0)});
  const exteriorLight=createExteriorSmokeLight(device,{beforeReplace:()=>prototype.setSceneDistributedLightFrame(null)});
  const {uniform,texture,vec2,vec3,textureLoad,ivec2,positionWorld,normalWorld,screenCoordinate,Fn,If}=THREE.TSL;
  // Deferred surfaces reconstruct their world position per pixel. The default
  // positionWorld is the fullscreen carrier geometry, not the visible surface.
  const receiverPosition=Fn(([],builder)=>builder.context.positionWorld??positionWorld)();
  const translation=uniform(new THREE.Vector3()),scale=uniform(1),surfaceGain=uniform(1);
  const surfaceOn=uniform(surfaceEnabled,'bool');
  const distBlackTexture=device.createTexture({label:'hybrid particle distributed black atlas',size:[1,1],format:'rgba16float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  let nextDistVersion=0;
  const makeDistExternal=(tex,w,h)=>{const ext=new THREE.ExternalTexture(tex);ext.image={width:w,height:h,depth:1};ext.format=THREE.RGBAFormat;ext.type=THREE.HalfFloatType;ext.colorSpace=THREE.NoColorSpace;ext.minFilter=ext.magFilter=THREE.LinearFilter;ext.generateMipmaps=false;ext.version=++nextDistVersion;return ext;};
  const distFluenceNode=texture(makeDistExternal(distBlackTexture,1,1)),distFluxDirNode=texture(makeDistExternal(distBlackTexture,1,1));
  distFluenceNode.setUpdateMatrix(false);distFluxDirNode.setUpdateMatrix(false);
  const useParticleDistVolume=uniform(false,'bool');
  const distWorldMin=uniform(new THREE.Vector3(-1,-1,-1)),distWorldMax=uniform(new THREE.Vector3(1,3,1));
  const distGrid=uniform(new THREE.Vector3(16,16,16)),distTilesX=uniform(8.0),distAtlasInvSize=uniform(new THREE.Vector2(1/128,1/32));
  let adoptedDistKey=null,adoptedDistFluence=null,adoptedDistFluxDir=null;
  const paired=uniform(pointSampling==='paired','bool');
  const budgeted=uniform(pointEvaluationBudget>0,'bool'),evaluatedSources=uniform(sourceEvaluationCount(pointCount,pointEvaluationBudget,pointSampling),'int');
  let comparison=validateShadowComparison(shadowComparison);
  const worldCellSize=uniform(comparison.worldCellSize);
  const casterScene=createFireShadowCasters({scene,giProxies,enabled:surfaceEnabled});
  let points,external,lights,irradiance,prepareSurfaceSampling,smokeShadow,particleGraphMode=false;
  let sourceDomain=sceneSourceDomain(),builtDomain=null,sourceRadius=Math.sqrt(11);
  function buildPoints(count){
  const sharedPreparation=comparison.implementation==='shared';
  const filterPattern=sharedPreparation?{count:filterSamples,bytes:0,route:'runtime-arithmetic',reason:null,node:null}:{count:filterSamples,bytes:0,route:'arithmetic',reason:'legacy-comparison',node:null};
  const grain=comparison.grain==='ordered'?null:shadowGrainNode(comparison.grain==='world'?receiverPosition.div(worldCellSize):vec3(screenCoordinate.xy,0),THREE.TSL,comparison.grain==='screen-animated'?THREE.TSL.frameId:null);
  points=createPointRegions(device,{count,partition:'spatial'});
  smokeShadow=(smokeShadowSteps||typeof renderer.initTexture==='function')?createFireSmokeShadow(device,{points:points.texture,count,steps:smokeShadowSteps,resolution:smokeShadowResolution,filter:smokeShadowFilter,angleDegrees:smokeShadowFilterAngle,tapsPerAxis:smokeShadowFilterTaps,mediumResolution:smokeShadowMediumResolution,renderer}):null;
  external=new THREE.ExternalTexture(points.texture);
  external.image={width:count,height:2};external.format=THREE.RGBAFormat;external.type=THREE.FloatType;
  external.colorSpace=THREE.NoColorSpace;external.minFilter=external.magFilter=THREE.NearestFilter;external.generateMipmaps=false;
  lights=Array.from({length:count},(_,i)=>{
    const region=textureLoad(external,ivec2(i,0)),energy=textureLoad(external,ivec2(i,1)).rgb;
    const position=region.xyz.mul(scale).add(translation);
    const filterCoordinates=grain?.coordinates??paired.select(vec2(screenCoordinate.x.div(2).floor(),screenCoordinate.y),screenCoordinate.xy);
    const shadow=createShadow({renderer,scene,sourceNode:position,receiverNode:receiverPosition,normalNode:normalWorld,requested:true,resolution:shadowResolution,sourceRadius:()=>translation.value.length()+scale.value*sourceRadius,sourceSizeNode:region.w.max(0).sqrt().mul(scale),shadowSoftness,shadowSampling,shadowEdgeFilter,filterCoordinates,screenAligned:comparison.grain!=='world',sharedPreparation,blockerSamples,filterSamples,filterPattern,runtimeQuality:true});
    // Source coefficients use volume-local lengths. Express distance there;
    // scaling the object should not silently scale its radiometric brightness.
    const delta=position.sub(receiverPosition).div(scale),distance2=delta.dot(delta);
    const direction=delta.div(distance2.sqrt().max(1e-6));
    const medium=smokeShadow?smokeShadow.visibility(region.xyz,receiverPosition.sub(translation).div(scale),i):THREE.TSL.float(1);
    return {shadow,irradiance:energy.div(distance2.add(region.w)).mul(normalWorld.dot(direction).max(0)).mul(shadow.visibility).mul(medium)};
  });
  const currentLights=lights;
  if(particleGraphMode){
    // Compile only the 2 pyramid surface atlases when pyramid surface lighting is active:
    // multi-map PBR materials (such as TRELLIS2 learned PBR on the 4K kiln) already consume
    // 11+ fragment samplers before fire lighting, so co-binding 4 legacy shadow maps + 2 atlases
    // would exceed WebGPU's 16-sampler per-stage limit.
    prepareSurfaceSampling=()=>{};
    irradiance=Fn(()=>{
      const sum=vec3(0).toVar();
      If(surfaceOn.and(useParticleDistVolume),()=>{
        const uvw=receiverPosition.sub(distWorldMin).div(distWorldMax.sub(distWorldMin)).clamp(vec3(0.0),vec3(1.0));
        const sliceCoord=uvw.z.mul(distGrid.z).sub(0.5);
        const s0=sliceCoord.floor().clamp(0.0,distGrid.z.sub(1.0));
        const s1=s0.add(1.0).clamp(0.0,distGrid.z.sub(1.0));
        const sMix=sliceCoord.sub(s0).clamp(0.0,1.0);
        const inTile=vec2(uvw.x.mul(distGrid.x),uvw.y.mul(distGrid.y)).clamp(vec2(0.5),vec2(distGrid.x,distGrid.y).sub(0.5));
        const uvFor=s=>vec2(s.mod(distTilesX).mul(distGrid.x).add(inTile.x),s.div(distTilesX).floor().mul(distGrid.y).add(inTile.y)).mul(distAtlasInvSize);
        const uv0=uvFor(s0),uv1=uvFor(s1);
        const phi=THREE.TSL.mix(distFluenceNode.sample(uv0).rgb,distFluenceNode.sample(uv1).rgb,sMix);
        const d=THREE.TSL.mix(distFluxDirNode.sample(uv0).xyz,distFluxDirNode.sample(uv1).xyz,sMix);
        const domainHalfWidth=distWorldMax.sub(distWorldMin).x.mul(0.5).max(1e-4);
        const exteriorNorm=distWorldMin.sub(receiverPosition).max(receiverPosition.sub(distWorldMax)).max(vec3(0.0)).length().div(domainHalfWidth);
        const falloff=THREE.TSL.float(1.0).div(exteriorNorm.mul(exteriorNorm).mul(3.0).add(exteriorNorm.mul(1.5)).add(1.0));
        const p1=THREE.TSL.float(0.25).sub(d.dot(normalWorld).mul(0.5)).max(0.0);
        sum.assign(phi.mul(p1).mul(falloff));
      });
      return sum.mul(surfaceGain);
    })();
  }else{
    prepareSurfaceSampling=()=>{
      grain?.bits.toStack();
      // Derivatives must be evaluated in uniform flow, before source selection.
      for(const light of currentLights)light.shadow.prepareSampling?.();
    };
    irradiance=Fn(()=>{
      prepareSurfaceSampling();
      const sum=vec3(0).toVar();
      If(surfaceOn,()=>{
        // Three expands an expression separately in each branch that uses it.
        // Select sources first so each shadow and smoke calculation has one site.
        const pixel=screenCoordinate.x.floor().add(screenCoordinate.y.floor());
        const phase=(grain?grain.bits.shiftRight(THREE.TSL.uint(4)).mod(THREE.TSL.uint(count)):pixel.mod(count)).toInt().toVar();
        const firstPair=grain?.firstPair??pixel.mod(2).lessThan(1);
        // sourceEvaluationCount includes the paired and all-source defaults.
        const weight=THREE.TSL.float(count).div(evaluatedSources).toVar();
        for(let i=0;i<count;i++){
          const inBudget=THREE.TSL.int(i).sub(phase).add(count).mod(count).lessThan(evaluatedSources);
          const inPair=i%2===0?firstPair:firstPair.not();
          const selected=count===4?budgeted.select(inBudget,paired.not().or(inPair)):budgeted.not().or(inBudget);
          If(selected,()=>sum.addAssign(currentLights[i].irradiance.mul(weight)));
        }
      });
      return sum.mul(surfaceGain);
    })();
  }
  }
  function releasePoints(){for(const light of lights)light.shadow.dispose();smokeShadow?.dispose(renderer);delete renderer.backend.get(external).texture;external.dispose();points.destroy();}
  buildPoints(pointCount);
  const originals=new Map(),localVisibility=createLocalSceneVisibility();let gather=null,geometryRevision=null,frame=null,disposed=false,valid=false;
  let gain=1,sourceSoftness=0,surfaceScattering=false,smokeMode='distributed',angularPattern='fixed',angularRotation=0,retainComparisons=false;
  const cadence=createSceneLightingCadence();
  let lightingRequested=null,lightingApplied=null,lightingError=null,completedSolves=0,rejectedPlan=null;
  let frameDomain=null,frameSurface=false,frameSettings=null,appearanceEdit=0;
  const sceneValues=()=>({gain,environmentBlur:smokeEnvironmentBlur,lightSurfaces:surfaceEnabled,volumeGrid,directions,sourceGrid:SCENE_SOURCE_GRID});
  function sourceDimensions(width){
    return prototype.sceneLightGridDimensions?.(width)??sceneLightGridDimensions(width,sourceDomain.dimensions[0],sourceDomain.dimensions[1],device.limits);
  }
  function validateLightPlan(next,pattern=angularPattern) {
    const dimensions=sourceDimensions(next.sourceGrid);
    volumeGatherPlan({volumeGrid:next.volumeGrid,directions:next.directions,sourceDimensions:dimensions,smokeRefinement,angularPattern:pattern,
      sceneLightCount:collectSceneSmokeLights(scene,sourceTransform).lights.length},device.limits);
    return dimensions;
  }
  function lightingSettings(patch){
    if(disposed)throw Error('hybrid lighting disposed');
    if(patch===null){
      if(lightingRequested)appearanceEdit=++nextAppearanceEdit;
      cadence.clear();lightingRequested=null;lightingApplied=null;lightingError=null;rejectedPlan=null;
      if(!surfaceEnabled)cancelReceivers();
      smokeEnvironment.setBlur(smokeEnvironmentBlur);casterScene.setEnabled(surfaceEnabled);surfaceOn.value=surfaceEnabled&&frameSurface;
      return null;
    }
    for(const key of Object.keys(patch))if(!['enabled','intervalMs','gain','environmentBlur','lightSurfaces','volumeGrid','directions','sourceGrid'].includes(key))throw Error('Unknown live lighting control '+key);
    const prior=lightingRequested??{enabled:true,...sceneValues()};
    const next={...sceneValues(),...cadence.read(),...patch};
    nonnegative(next.gain);validateSmokeEnvironmentBlur(next.environmentBlur);
    if(typeof next.lightSurfaces!=='boolean')throw Error('Lighting surfaces must be boolean');
    // Keep the kill switch available even if a former quality setting no
    // longer fits after a domain resize.
    if(['volumeGrid','directions','sourceGrid'].some(key=>key in patch))validateLightPlan(next);
    const requested=cadence.configure(next);
    if(['enabled','gain','environmentBlur','volumeGrid','directions','sourceGrid'].some(key=>requested[key]!==prior[key])||!lightingRequested)appearanceEdit=++nextAppearanceEdit;
    if(!lightingRequested&&valid&&frame)lightingApplied=frameSettings;
    lightingRequested=requested;lightingError=null;rejectedPlan=null;
    if(!requested.enabled){lightingApplied=null;valid=false;surfaceOn.value=false;prototype.setSceneDistributedLightFrame(null);}
    if(!requested.lightSurfaces)surfaceOn.value=false;
    if(!requested.enabled||!requested.lightSurfaces)cancelReceivers();
    else if(particleGraphMode&&!particleSurfacesActive()&&!pyramidSupersedesLegacy()){
      particleGraphMode=false;
      if(surfacesInstalled){surfaceOn.value=false;requestRebuild();}
      else{releasePoints();buildPoints(pointCount);}
    }
    return requested;
  }
  function lightingState(){
    return {requested:cadence.read(),applied:lightingApplied,completedSolves,error:status.status==='lighting-compile-failed'?status.error:receiverError??lightingError,
      source:frame?{frame:frame.frame,generation:frame.generation}:null,
      native:sceneValues(),widthStep:prototype.sceneLightGridWidthStep?.()??sceneLightGridWidthStep(...sourceDomain.dimensions)};
  }
  function prepareLive(field){
    syncParticleDistributedSurfaces();
    if(pyramidSupersedesLegacy()||rebuildPending())return;
    if(!lightingRequested)return prepare(field,sceneValues(),appearanceEdit||null);
    const edit=cadence.begin(performance.now());
    if(!edit)return;
    let submitted=false;
    try{
      prepare(field,edit,appearanceEdit);
      lightingApplied=frameSettings;lightingError=null;submitted=true;
    }catch(error){lightingError=String(error.message);if(!rebuildPending())rejectedPlan=field.domainIdentity??null;}
    finally{
      void device.queue.onSubmittedWorkDone().then(()=>{if(submitted)completedSolves++;},error=>{
        if(disposed)return;
        lightingError=String(error.message);lightingApplied=null;valid=false;surfaceOn.value=false;prototype.setSceneDistributedLightFrame(null);
      }).finally(()=>cadence.complete());
    }
  }
  const liveSourcePolicy={
    mode:()=>!lightingRequested?'strict':lightingRequested.enabled?'paced':'off',
    due:domain=>{
      syncParticleDistributedSurfaces();
      return !pyramidSupersedesLegacy()&&cadence.due(performance.now())&&!rebuildPending()&&status.status!=='lighting-compile-failed'&&rejectedPlan!==domain;
    },
    sourceWidth:()=>lightingRequested.sourceGrid,
    validateSource:()=>validateLightPlan(lightingRequested),
    rejectSource(error,domain){lightingError=String(error.message);rejectedPlan=domain;},
    retain(domain){
      syncParticleDistributedSurfaces();
      if(!lightingRequested||rebuildPending()||pyramidSupersedesLegacy())return;
      if(!valid||domain!==frameDomain){lightingApplied=null;surfaceOn.value=useParticleDistVolume.value&&particleGraphMode&&surfacesInstalled&&wantsSurfaces();prototype.setSceneDistributedLightFrame(null);}
      else surfaceOn.value=((lightingRequested.lightSurfaces&&frameSurface&&!particleGraphMode)||(useParticleDistVolume.value&&particleGraphMode))&&surfacesInstalled&&wantsSurfaces();
    },
  };
  let sourceTransform=validateSceneSourceTransform();
  const status={identity:'hybrid-distributed-smoke-point-surfaces-v0',status:'awaiting-source',surfaceTransport:'gpu-point-regions',surfaceReceivers:0,pointCount,shadowResolution,shadowSoftness,shadowSampling,blockerSamples,filterSamples,maxShadowResolution:device.limits.maxTextureDimension2D,volumeGrid,directions,
    geometryBuilds:0,visibilityBuilds:0,previewStale:false,receiverSpacingRequested:0,surfaceReconstructionRequested:0,
    limitations:['point-region-surface-approximation','center-cube-area-shadow-approximation','GPU-smoke-visibility-refresh-on-transform','CPU-local-BVH-rebuild-on-vertex-or-topology-edit','no-surface-bounce']};
  let rebuildRevision=0,rebuildTask=null,rebuilding=false;
  const rebuildPending=()=>Boolean(rebuilding||rebuildTask);
  const pyramidSupersedesLegacy=()=>Boolean(!disposed&&prototype.isPyramidDistributedLightingActive?.());
  function replaceLighting(){
    releasePoints();buildPoints(pointCount);installAllMaterials();
    for(const row of originals.values())for(const material of row.owned){material.sceneRadianceNode=irradiance;surfaceLighting?.bind(material,irradiance,prepareSurfaceSampling);material.needsUpdate=true;}
  }
  const particleSurfacesActive=()=>{
    const df=prototype.particleDistributedLightField?.();
    return Boolean(!disposed&&df?.status==='effective'&&df.fluenceAtlas&&df.fluxDirAtlas&&df.device===device);
  };
  const hybridWantsSurfaces=()=>!pyramidSupersedesLegacy()&&(lightingRequested?lightingRequested.enabled&&lightingRequested.lightSurfaces:surfaceEnabled);
  const wantsSurfaces=()=>hybridWantsSurfaces()||particleSurfacesActive();
  let receiverTask=null,receiverRequest=null,receiverError=null,failedArrivals=null;
  function cancelReceivers(){
    const changed=receiverRequest||receiverError;
    receiverRequest?.abort();
    receiverRequest=null;receiverError=null;failedArrivals=null;
    delete status.receiverError;delete status.preparingReceivers;
    if(changed&&!disposed)onStatus({...status});
  }
  function stageReceivers(arrivals=failedArrivals){
    if(receiverRequest)return;
    cancelReceivers();
    const request=receiverRequest=new AbortController();
    const wanted=()=>!disposed&&receiverRequest===request&&wantsSurfaces();
    status.preparingReceivers=true;onStatus({...status});
    receiverTask=(async()=>{
      try{
        // A material edit, new mesh or ordinary light change invalidates the
        // old candidate. Recollect after the intervening renderer operation.
        const build=()=>buildReceivers(view=>{arrivals=view;});
        while(wanted()&&!await rebuild.stage(build,wanted,request.signal)){}
      }catch(error){
        if(!wanted())return;
        failedArrivals=arrivals;
        status.receiverError=receiverError=String(error.message);
        throw error;
      }finally{
        if(receiverRequest===request){
          receiverRequest=null;delete status.preparingReceivers;
          if(!disposed)onStatus({...status});
        }
      }
    })();
    receiverTask.catch(()=>{}); // Synchronous controls report through lightingState.
  }
  function prepareSurfaceMaterials(){
    if(disposed||(!rebuild?.prepare&&!rebuild?.stage)||rebuildTask)return;
    if(status.status==='lighting-compile-failed')requestRebuild({firstUse:!wantsSurfaces()});
    else if((!surfacesInstalled||receiverError)&&wantsSurfaces()){
      if(rebuild.stage)stageReceivers();
      else requestRebuild({firstUse:true});
    }
  }
  function requestRebuild({firstUse=false}={}){
    cancelReceivers();
    const revision=++rebuildRevision;
    if(!rebuild){valid=false;replaceLighting();status.status='awaiting-source';return;}
    status.status='compiling-lighting';delete status.error;onStatus({...status});
    if(rebuildTask)return;
    const quiescent=rebuild.hold(true);
    rebuildTask=Promise.resolve().then(async()=>{
      await quiescent;
      rebuilding=true;valid=false;
      // Only a layout edit retires the current shadow resources. An edit
      // overtaking first use is folded into the same held preparation.
      let compiled=firstUse?revision:0;
      do {
        if(disposed)return;
        const layoutChanged=compiled!==rebuildRevision;
        let preparingReceivers=false;
        compiled=rebuildRevision;
        const apply=()=>{
          if(disposed)return;
          if(rejectedSurfaces&&!wantsSurfaces())restoreMaterials();
          if(wantsSurfaces())surfacesInstalled=true;
          preparingReceivers=surfacesInstalled;
          if(layoutChanged)replaceLighting();
          else installAllMaterials();
          surfaceOn.value=Boolean(surfacesInstalled&&useParticleDistVolume.value&&particleGraphMode&&wantsSurfaces());
        };
        try{
          if(rebuild.prepare)await rebuild.prepare(apply);
          else {apply();await rebuild.compile();}
          rejectedSurfaces=false;
        }catch(error){
          // If the operator switched off during the failing compile, prepare
          // the ordinary graph under this same hold. Propagate its own errors.
          rejectedSurfaces=surfacesInstalled;
          if(disposed||!preparingReceivers||wantsSurfaces())throw error;
        }
        // Surfaces may also have been re-enabled after apply ran unlit.
      } while(!disposed&&(rejectedSurfaces||compiled!==rebuildRevision||(!surfacesInstalled&&wantsSurfaces())));
      if(!disposed){rebuilding=false;if(lightingError==='lighting compilation pending')lightingError=null;status.status='awaiting-source';rebuild.hold(false);onStatus({...status});}
    }).catch(error=>{
      if(!disposed){status.status='lighting-compile-failed';status.error=String(error.message);onStatus({...status});}
      throw error;
    }).finally(()=>{rebuildTask=null;if(disposed)rebuild.hold(false);});
    // Keep a failed compile visible and held until retry/disposal, without an
    // unhandled rejection from synchronous UI setters. whenRebuilt rejects.
    rebuildTask.catch(()=>{});
  }
  // Saved lighting can override the native switch after mount. Wait for
  // actual demand before changing materials or the GI MRT.
  // Keep the installed graph through later toggles via the surfaceOn uniform.
  let surfacesInstalled=false,rejectedSurfaces=false;
  function receiverMaterials(source){
    const list=Array.isArray(source)?source:[source];
    return list.every(m=>m.isMeshStandardMaterial||m.isMeshStandardNodeMaterial||m.isMeshPhysicalMaterial||m.isMeshPhysicalNodeMaterial)?list:null;
  }
  // A recipe can replace one slot in the installed array in place. Keep
  // ownership independent of that array, even while a successor is pending.
  function installed(row,material){
    return row&&material===row.installed&&(!Array.isArray(material)||
      (material.length===row.owned.length&&row.owned.every((m,i)=>m===material[i])));
  }
  function releaseReceivers(row,successor){
    for(const [i,m] of row.owned.entries()){
      if(successor?.owned[i]===m)continue;
      surfaceLighting?.unbind(m);m.dispose();
    }
  }
  function cloneReceivers(source,list,bindings,prior){
    const owned=[],created=[],sources=[];
    try{
      for(const [i,original] of list.entries()){
        if(prior?.owned[i]===original){
          owned.push(original);
          sources.push(Array.isArray(prior.source)?prior.source[i]:prior.source);
          continue;
        }
        sources.push(original);
        const material=cloneSceneRadianceMaterial(renderer.library,original),setup=material.setupMaterialLightings;
        owned.push(material);created.push(material);
        // The callback below injects a live graph outside Three's standard
        // material properties. Expose it to the material observer as well:
        // otherwise unchanged GI-source surfaces can skip uniform/binding
        // refresh and submit a destroyed texture after a live shadow resize.
        material.sceneRadianceNode=irradiance;
        const cacheKey=material.customProgramCacheKey;
        // This injected graph is not one of NodeMaterial's enumerated node
        // properties. A version bump alone can reuse its old texture bindings.
        material.customProgramCacheKey=function(){return `${cacheKey.call(this)}:hybrid:${irradiance.uuid}`;};
        bindings?.bind(material,irradiance,prepareSurfaceSampling);
        material.setupMaterialLightings=function(builder){return [...setup.call(this,builder),new THREE.IrradianceNode(surfaceLighting?.forMaterial(builder,this,irradiance)??irradiance)];};

      }
      return {source:Array.isArray(source)?sources:sources[0],installed:Array.isArray(source)?owned.slice():owned[0],owned,created};
    }catch(error){
      for(const material of created){bindings?.unbind(material);material.dispose();}
      throw error;
    }
  }
  function installMaterials(root=scene){
    if(!surfacesInstalled)return;
    root.traverseVisible(mesh=>{
      if(!mesh.isMesh)return;
      const prior=originals.get(mesh);if(installed(prior,mesh.material))return;
      const list=receiverMaterials(mesh.material);if(!list)return;
      const row=cloneReceivers(mesh.material,list,surfaceLighting,prior);
      if(prior)releaseReceivers(prior,row);
      originals.set(mesh,row);mesh.material=row.installed;
    });
  }
  // Inspect the same mounted representation and camera used for drawing.
  // Loaded alternatives outside this view remain ordinary materials.
  const frustum=new THREE.Frustum(),projection=new THREE.Matrix4();
  function needsReceiver(mesh){
    const prior=originals.get(mesh);
    return !installed(prior,mesh.material)||mesh.geometry!==prior.geometry;
  }
  function visitView(receive,arrivalsOnly=false){
    const lights=new Map();
    const camera=surfaceLighting.camera;
    // The beauty frame just updated both matrices. Off-frame collection and
    // validation also run during edits, so refresh them in that case.
    if(!arrivalsOnly){camera.updateMatrixWorld();scene.updateMatrixWorld();}
    frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse),
      camera.coordinateSystem,camera.reversedDepth);
    scene.traverseVisible(object=>{
      if(!object.layers.test(camera.layers))return;
      if(object.isLight){lights.set(object,object.castShadow);return;}
      if(!object.isMesh)return;
      if(arrivalsOnly&&!needsReceiver(object))return;
      if(object.frustumCulled&&!frustum.intersectsObject(object))return;
      const list=receiverMaterials(object.material);
      if(list&&list.some(m=>m.visible))receive(object,list);
    });
    return lights;
  }
  function sameLights(previous,current){
    if(previous.size!==current.size)return false;
    for(const [light,shadow] of current)if(!previous.has(light)||previous.get(light)!==shadow)return false;
    return true;
  }
  let forwardedParticleEnv=false;
  function syncParticleDistributedSurfaces(){
    if(disposed)return false;
    const df=prototype.particleDistributedLightField?.();
    const active=Boolean(df?.status==='effective'&&df.fluenceAtlas&&df.fluxDirAtlas&&df.device===device);
    const wantsParticleEnv=Boolean(prototype.wantsSceneEnvironmentTexture?.()||active);
    if(wantsParticleEnv){
      smokeEnvironment.setBlur(lightingRequested?.environmentBlur??smokeEnvironmentBlur);
      const envFrame=smokeEnvironment.frame();
      prototype.setSceneEnvironmentTexture?.(envFrame?.texture??null,envFrame?.metadata?.generation??0);
      forwardedParticleEnv=true;
    }else if(forwardedParticleEnv){
      prototype.setSceneEnvironmentTexture?.(null,0);
      forwardedParticleEnv=false;
    }
    if(!active){
      if(adoptedDistKey!==null){
        distFluenceNode.value=makeDistExternal(distBlackTexture,1,1);
        distFluxDirNode.value=makeDistExternal(distBlackTexture,1,1);
        adoptedDistKey=null;adoptedDistFluence=null;adoptedDistFluxDir=null;
      }
      useParticleDistVolume.value=false;
      if(particleGraphMode&&hybridWantsSurfaces()){
        particleGraphMode=false;
        if(surfacesInstalled){surfaceOn.value=false;requestRebuild();}
        else{releasePoints();buildPoints(pointCount);}
      }else{
        surfaceOn.value=Boolean(surfacesInstalled&&hybridWantsSurfaces()&&frameSurface&&!particleGraphMode&&!rebuildPending());
      }
      return false;
    }
    const key=`${df.generation}:${df.atlasWidth}x${df.atlasHeight}`;
    if(adoptedDistKey!==key||adoptedDistFluence!==df.fluenceAtlas||adoptedDistFluxDir!==df.fluxDirAtlas){
      distFluenceNode.value=makeDistExternal(df.fluenceAtlas,df.atlasWidth,df.atlasHeight);
      distFluxDirNode.value=makeDistExternal(df.fluxDirAtlas,df.atlasWidth,df.atlasHeight);
      adoptedDistKey=key;adoptedDistFluence=df.fluenceAtlas;adoptedDistFluxDir=df.fluxDirAtlas;
    }
    distWorldMin.value.set(...df.worldMin);
    distWorldMax.value.set(...df.worldMax);
    distGrid.value.set(df.grid,df.gridY,df.gridZ??df.grid);
    distTilesX.value=df.tilesX;
    distAtlasInvSize.value.set(1/df.atlasWidth,1/df.atlasHeight);
    useParticleDistVolume.value=true;
    if(!particleGraphMode){
      particleGraphMode=true;
      if(surfacesInstalled){
        surfaceOn.value=false;
        requestRebuild();
        return true;
      }
      releasePoints();buildPoints(pointCount);
    }
    if(!surfacesInstalled&&!receiverError)prepareSurfaceMaterials();
    surfaceOn.value=Boolean(surfacesInstalled&&!rebuildPending());
    return true;
  }
  function prepareVisibleReceivers(){
    syncParticleDistributedSurfaces();
    if(!rebuild?.stage||!surfacesInstalled||disposed||!wantsSurfaces()||receiverRequest||rebuildTask||rejectedSurfaces)return;
    let arrivals,count=0,unchanged=!!failedArrivals;
    const full=failedArrivals?.full;
    const lights=visitView((mesh,list)=>{
      count++;
      if(unchanged&&!failedArrivals.matches.get(mesh)?.({rejection:true}))unchanged=false;
      if(!full||needsReceiver(mesh))(arrivals??=new Map()).set(mesh,list);
    },!full);
    if(!arrivals){
      if(receiverError)cancelReceivers();
      return;
    }
    // Suppress only the rejected view. A new edit can change the actual
    // inputs without changing a Three material identity or version.
    if(unchanged&&failedArrivals.count===count&&sameLights(failedArrivals.lights,lights))return;
    // Also cover rejection before detail loading reaches the compiler.
    const matches=new WeakMap();
    for(const [mesh,list] of arrivals)matches.set(mesh,receiverCheck(mesh,list));
    stageReceivers({matches,count:arrivals.size,lights});
  }
  function receiverCheck(mesh,list){
    const geometry=mesh.geometry,source=mesh.material,shadow=mesh.receiveShadow;
    const slots=list.map(m=>{
      const program=materialProgramSource(sceneRadianceSourceMaterial(m)),parameterKey=program?.parameterKey;
      const props=Object.entries(m).map(([k,v])=>[k,v?.isColor||v?.isVector2||v?.isVector3?v.clone():v]);
      // Glaze clones observe the very same uniforms throughout compilation.
      // Only a rejection must still belong to the values we started with.
      return (current,rejection)=>current===m&&
        (program?.parameterKey===parameterKey||(!rejection&&program.sharedReceiverUniforms))&&props.every(([key,v])=>Object.is(m[key],v)||
        ((v?.isColor||v?.isVector2||v?.isVector3)&&m[key]!=null&&v.equals(m[key])));
    });
    return ({rejection=false}={})=>mesh.material===source&&mesh.geometry===geometry&&mesh.receiveShadow===shadow&&
      list.length===slots.length&&slots.every((check,i)=>check(list[i],rejection));
  }
  function buildReceivers(remember){
    const rows=new Map(),materials=new Map(),checks=new Map(),changed=new Set();
    let lights,full=false;
    const bindings=surfaceLighting.prepareBindings(renderer);
    const discard=()=>{
      bindings?.discard();
      for(const row of rows.values())for(const material of row.created)material.dispose();
    };
    function collect(view){
      // A change of detail can replace one mesh while its neighbours stay
      // put. Preserve their exact material identities and compiled objects.
      for(const [mesh,row] of rows){
        if(view.has(mesh))continue;
        for(const m of row.created){bindings.unbind(m);m.dispose();}
        rows.delete(mesh);
      }
      materials.clear();checks.clear();changed.clear();full=false;
      const matches=new WeakMap();
      for(const [mesh,list] of view){
        const check=receiverCheck(mesh,list);
        checks.set(mesh,check);
        if(needsReceiver(mesh)){
          changed.add(mesh);matches.set(mesh,check);
        }
      }
      // Refresh may have replaced the entire set of arriving receivers.
      if(surfacesInstalled)remember({matches,count:changed.size,lights});
      for(const [mesh,list] of view){
        const source=mesh.material,prior=originals.get(mesh);
        if(!rows.has(mesh)&&!installed(prior,source))rows.set(mesh,cloneReceivers(source,list,bindings,prior));
        materials.set(mesh,rows.get(mesh)?.installed??source);
      }
    }
    function readView({initial=false,rejection=false}={}){
      const view=new Map();
      const current=visitView((mesh,list)=>view.set(mesh,list));
      if(initial)lights=current;
      else if(!sameLights(lights,current))return null;
      // A shared uniform survives ordinary validation. On failure compare
      // its exact value only if this preparation included that receiver.
      for(const [mesh,check] of checks){
        if(!check({rejection:rejection&&(full||changed.has(mesh))}))return null;
      }
      return view;
    }
    try{collect(readView({initial:true}));}catch(error){discard();throw error;}
    return {materials,changed,lights:surfacesInstalled?lights:null,enter:bindings.enter,discard,
      trackFullView(){
        if(full)return;
        full=true;
        if(surfacesInstalled)remember({matches:new WeakMap(checks),count:checks.size,lights,full});
      },
      matches({rejection=false}={}){
        const view=readView({rejection});
        return view!==null&&view.size===materials.size&&[...view.keys()].every(mesh=>materials.has(mesh));
      },
      refresh(){
        const view=readView();
        if(!view||![...view.keys()].some(mesh=>materials.has(mesh)))return false;
        collect(view);
        return true;
      },
      commit(){
        bindings.commit();
        for(const [mesh,row] of rows){
          const prior=originals.get(mesh);
          if(prior)releaseReceivers(prior,row);
          originals.set(mesh,row);mesh.material=row.installed;
        }
        for(const mesh of materials.keys())originals.get(mesh).geometry=mesh.geometry;
        if(!surfacesInstalled)surfaceOn.value=Boolean(useParticleDistVolume.value&&wantsSurfaces());
        surfacesInstalled=true;
      },
    };
  }
  function releaseProxyMaterials(root){
    root.traverse(mesh=>{
      const row=originals.get(mesh);if(!row)return;
      if(mesh.material===row.installed)mesh.material=Array.isArray(row.source)
        ?mesh.material.map((m,i)=>m===row.owned[i]?row.source[i]:m):row.source;
      releaseReceivers(row);
      originals.delete(mesh);
    });
  }
  function restoreMaterials(){
    for(const root of surfaceLighting?.proxyRoots??[])releaseProxyMaterials(root);
    for(const [mesh,row] of originals){
      if(mesh.material===row.installed){
        // Preserve edits to the installed material without contaminating an
        // authored material shared by a separately edited mesh.
        const restored=[].concat(mesh.material).map((current,i)=>{
          if(current!==row.owned[i])return current;
          const m=Array.isArray(row.source)?row.source[i]:row.source;
          const copy=m.clone(),type=m.isMeshPhysicalMaterial||m.isMeshPhysicalNodeMaterial?THREE.MeshPhysicalMaterial:THREE.MeshStandardMaterial;
          type.prototype.copy.call(copy,row.owned[i]);return copy;
        });mesh.material=Array.isArray(row.source)?restored:restored[0];
      }
      releaseReceivers(row);
    }
    originals.clear();
    surfacesInstalled=false;
    if(rejectedSurfaces)surfaceLighting?.discardUnusedCapture(renderer);
  }
  function installAllMaterials(){
    installMaterials();
    for(const root of surfaceLighting?.proxyRoots??[])installMaterials(root);
  }
  const releaseProxyAdapter=surfaceLighting?.setProxyMaterialAdapter({install:root=>{if(!rebuild?.stage)installMaterials(root);},release:releaseProxyMaterials});
  function prepare(field,recipe,editIdentity){
    // Until promotion the field is a genuine smoke-only solve, including
    // the applied settings reported to the editor. Never install on a draw.
    if(recipe.lightSurfaces&&rebuild?.stage&&!surfacesInstalled){
      if(!receiverError)prepareSurfaceMaterials();
      recipe={...recipe,lightSurfaces:false};
    }
    const {volumeGrid,directions,gain,environmentBlur,lightSurfaces}=recipe;
    if(disposed)throw new Error('hybrid lighting disposed');
    const previous={valid,frame,gather,geometryRevision,builtDomain,frameDomain,frameSurface,frameSettings};
    let candidate=null,installed=false,replacing=false,surfacesTouched=false;
    valid=false;
    if(particleGraphMode&&!particleSurfacesActive()){
      particleGraphMode=false;
      if(surfacesInstalled){surfaceOn.value=false;requestRebuild();}
      else{releasePoints();buildPoints(pointCount);}
    }
    if(rebuildPending()||status.status==='lighting-compile-failed')throw Error(status.error??'lighting compilation pending');
    try {
      sourceTransform=validateSceneSourceTransform(field.source.worldTransform);
      sourceDomain=sceneLightingDomain(field.source);
      const domainKey=JSON.stringify([sourceDomain.hi,volumeGrid]);
      sourceRadius=Math.hypot(...sourceDomain.hi.map((x,a)=>Math.max(Math.abs(x),Math.abs(sourceDomain.lo[a]))));
      translation.value.set(...sourceTransform.translate);scale.value=sourceTransform.scale;
      if(lightSurfaces)surfacesInstalled=true;
      if(surfacesInstalled&&!rebuild?.stage)installAllMaterials();
      casterScene.setEnabled(lightSurfaces);
      const flameBox={min:sourceDomain.lo.map((v,a)=>v*sourceTransform.scale+sourceTransform.translate[a]),max:sourceDomain.hi.map((v,a)=>v*sourceTransform.scale+sourceTransform.translate[a])};
      const started=performance.now(),snapshot=casterScene.withCapture(()=>localVisibility.snapshot(scene),{smokeVisibility:true,flameBox}),{revision,geometry:packed}=snapshot;
      status.localBvhBuilds=snapshot.localBuilds;status.visibilityMeshes=snapshot.meshCount;
      if(!gather||revision!==geometryRevision||domainKey!==builtDomain){
        replacing=true;
        status.status='building-smoke-world-visibility';onStatus({...status});
        const next=createVolumeGather(device,{geometry:packed,receivers:[],volumeGrid,sourceDimensions:sourceDomain.dimensions,smokeRefinement,directions,angularPattern,angularRotation,worldGeometry:true,samplingNoise:prototype.sceneLightSamplingTexture?.(),exteriorMedium:true});
        candidate=next;gather=next;geometryRevision=revision;builtDomain=domainKey;
        status.geometryBuilds++;status.visibilityBuilds++;status.lastGeometryBuildMs=performance.now()-started;status.staticTriangles=packed.triangleCount;
      }
      gather.setGeometryTransforms(packed.matrices);
      gather.setDirections(directions);gather.setAngularPattern(angularPattern,angularRotation);gather.setRetainComparisons(retainComparisons);
      if(angularPattern==='guided'){
        if(!getSourceGuide)throw new Error('hybrid guided smoke requires authored source guide');
        gather.setSourceGuide(deriveSourceGuide(getSourceGuide(),sourceTransform,sourceDomain));
      }
      // Even legacy smoke display may request scattered contribution to the
      // surface points; the gather owns that once-scattered source and gain.
      if(angularPattern==='regions'){if(!getSourceRegions)throw Error('multi-emitter sampling requires stable source regions');gather.setSourceRegions(getSourceRegions(sourceTransform,sourceDomain));}
      smokeEnvironment.setBlur(environmentBlur);
      const environment=smokeMode==='distributed'||surfaceScattering?smokeEnvironment.frame():null;
      const sceneLights=collectSceneSmokeLights(scene,sourceTransform);
      frame=gather.encode(field.source,{gain,sourceSoftness,surfaceScattering,smokeEnabled:smokeMode==='distributed',environment,sceneLights,samplingFrame:prototype.sceneLightSamplingFrame?.()??field.source.frame});
      const exterior=smokeMode==='distributed'?exteriorLight.encode(field.source,{geometry:packed,revision,directions,gain,sourceSoftness,environment,sceneLights}):null;
      const renderSurfaces=lightSurfaces;
      const reduction=renderSurfaces?points.encode(gather.transportSource()):null;
      const medium=renderSurfaces&&smokeShadowSteps&&smokeShadow?smokeShadow.encode(field.source,reduction):null;
      if(renderSurfaces){
        surfacesTouched=true;
        if(comparison.implementation==='shared')renderFireShadowBatch({scene,shadows:lights.map(light=>light.shadow),casterScene,flameBox});
        else casterScene.withCapture(()=>{for(const light of lights)light.shadow.render();},{flameBox});
      }
      frame={...frame,exterior,pointRegions:reduction,smokeShadow:medium,surfaceTransport:status.surfaceTransport,previewStale:false};
      frameDomain=field.domainIdentity??null;frameSurface=renderSurfaces;
      const distActive=syncParticleDistributedSurfaces();
      surfaceOn.value=renderSurfaces||(distActive&&surfacesInstalled&&wantsSurfaces());
      frameSettings={...recipe,sourceGrid:field.source.dimensions[0],sourceDimensions:field.source.dimensions.slice(),frame:frame.frame,generation:frame.generation};
      prototype.setSceneDistributedLightFrame(smokeMode==='distributed'?{texture:gather.smoke,...frame,environmentTexture:environment?.texture??null,heldPolicy:'paced-last-solve',domainIdentity:frameDomain,appearanceEdit:editIdentity}:null);
      installed=true;if(candidate)previous.gather?.destroy();
      valid=true;status.status='submitted-awaiting-presentation';delete status.error;onStatus({...status});
    } catch(error){
      status.status='preparation-failed';status.error=String(error.message);
      if(!installed&&replacing&&lightingRequested&&previous.valid&&previous.frameDomain===field.domainIdentity&&!field.source.exterior){
        candidate?.destroy();
        ({valid,frame,gather,geometryRevision,builtDomain,frameDomain,frameSurface,frameSettings}=previous);
        if(surfacesTouched)frameSurface=false;
        surfaceOn.value=lightingRequested.lightSurfaces&&frameSurface;
      }else{
        if(candidate&&!installed)previous.gather?.destroy();
        valid=false;lightingApplied=null;surfaceOn.value=false;prototype.setSceneDistributedLightFrame(null);
      }
      onStatus({...status});throw error;
    }
  }
  prototype.setSceneMediumSource(null);prototype.setSceneSourceFrameConsumer(prepareLive,liveSourcePolicy);
  const nonnegative=(v)=>{if(!Number.isFinite(v)||v<0)throw new Error('nonnegative finite gain required');return v;};
  function setQuadrature(value,sampling='all'){
    validateSourceQuadrature(value,sampling);
    validateSmoke(smokeShadowSteps,smokeShadowResolution,value);
    if(disposed)throw Error('hybrid lighting disposed');
    // Status observers serialize the entire configuration synchronously.
    // Publish a valid pair before requestRebuild notifies them.
    pointSampling=sampling;paired.value=sampling==='paired';
    evaluatedSources.value=sourceEvaluationCount(value,pointEvaluationBudget,sampling);
    if(value!==pointCount){
      pointCount=value;status.pointCount=value;requestRebuild();
    }
  }
  return {
    configureLiveLighting:lightingSettings,liveLightingState:lightingState,prepareSurfaceMaterials,prepareVisibleReceivers,
    setLightGrid(value){
      if(!Number.isSafeInteger(value)||value<1)throw Error('positive integer light grid required');
      volumeGatherPlan({volumeGrid:value,sourceDimensions:sourceDomain.dimensions,directions,smokeRefinement,
        sceneLightCount:collectSceneSmokeLights(scene,sourceTransform).lights.length},device.limits);
      if(value!==volumeGrid){volumeGrid=value;status.volumeGrid=value;if(!lightingRequested){valid=false;appearanceEdit=++nextAppearanceEdit;}}
    },
    setShadowEdgeFilter(value){if(typeof value!=='boolean')throw Error('shadow edge filter must be boolean');shadowEdgeFilter=value;for(const light of lights)light.shadow.setEdgeFilter(value);},
    setSmokeShadowQuality(value){
      const steps=value.steps??smokeShadowSteps,resolution=value.resolution??smokeShadowResolution,mediumResolution=value.mediumResolution??smokeShadowMediumResolution;
      const filter=value.filter??smokeShadowFilter,angleDegrees=value.angleDegrees??smokeShadowFilterAngle,tapsPerAxis=value.tapsPerAxis??smokeShadowFilterTaps;
      if(typeof filter!=='boolean')throw Error('smoke shadow filter must be boolean');
      validateShadowMediumResolution(mediumResolution);validateSmoke(steps,resolution);validateSmokeAngularFilter({angleDegrees,tapsPerAxis});if(disposed)throw Error('hybrid lighting disposed');
      if(steps===smokeShadowSteps&&resolution===smokeShadowResolution&&filter===smokeShadowFilter&&angleDegrees===smokeShadowFilterAngle&&tapsPerAxis===smokeShadowFilterTaps&&mediumResolution===smokeShadowMediumResolution)return;
      if(smokeShadow?.supportsLiveQuality){smokeShadow.setQuality({steps,resolution,filter,angleDegrees,tapsPerAxis,mediumResolution});valid=false;}
      smokeShadowSteps=steps;smokeShadowResolution=resolution;smokeShadowFilter=filter;smokeShadowFilterAngle=angleDegrees;smokeShadowFilterTaps=tapsPerAxis;smokeShadowMediumResolution=mediumResolution;
      if(!smokeShadow?.supportsLiveQuality)requestRebuild();
    },
    setSurfaceEnabled(value){if(typeof value!=='boolean')throw Error('surface lighting enabled must be boolean');if(disposed)throw Error('hybrid lighting disposed');if(surfaceEnabled===value)return;surfaceEnabled=value;if(!lightingRequested){if(!value)cancelReceivers();surfaceOn.value=value;casterScene.setEnabled(value);valid=false;}onStatus({...status});},
    async setShadowCasterLevel(value){await casterScene.setLevel(value);onStatus({...status});},
    setShadowBudget(patch){return casterScene.setShadowBudget(patch);},
    prepareShadowCasters({flameBox=null}={}){return casterScene.prepareCapture({flameBox});},
    setShadowComparison(value){
      const next=validateShadowComparison({...comparison,...value});
      if(disposed)throw Error('hybrid lighting disposed');
      const rebuild=next.implementation!==comparison.implementation||next.grain!==comparison.grain;
      comparison=next;worldCellSize.value=next.worldCellSize;
      if(rebuild)requestRebuild();
    },
    setSmokeEnvironmentBlur(value){const next=validateSmokeEnvironmentBlur(value);if(!lightingRequested&&next!==smokeEnvironmentBlur)appearanceEdit=++nextAppearanceEdit;smokeEnvironmentBlur=next;if(!lightingRequested)smokeEnvironment.setBlur(smokeEnvironmentBlur);},
    setGain(value){const next=nonnegative(value);if(!lightingRequested&&next!==gain)appearanceEdit=++nextAppearanceEdit;gain=next;},setSurfaceGain(value){surfaceGain.value=nonnegative(value);},
    setSurfaceScattering(value){surfaceScattering=!!value;},setSourceSoftness(value){sourceSoftness=validateSourceSoftness(value);},
    setSmokeMode(value){if(!['distributed','legacy'].includes(value))throw new Error('unknown smoke mode');smokeMode=value;},
    setDirections(value){volumeGatherPlan({volumeGrid,sourceDimensions:sourceDomain.dimensions,directions:value,smokeRefinement,angularPattern,sceneLightCount:collectSceneSmokeLights(scene,sourceTransform).lights.length},device.limits);if(!lightingRequested&&value!==directions)appearanceEdit=++nextAppearanceEdit;directions=value;status.directions=value;},
    setAngularPattern(pattern,rotation=0){if(!['fixed','spatial','blue','source','guided','regions','importance'].includes(pattern)||!Number.isFinite(rotation))throw new Error('valid angular pattern required');volumeGatherPlan({volumeGrid,sourceDimensions:sourceDomain.dimensions,directions,smokeRefinement,angularPattern:pattern},device.limits);if(!lightingRequested)gather?.setAngularPattern(pattern,rotation);angularPattern=pattern;angularRotation=rotation;},
    setRetainComparisons(value){retainComparisons=!!value;},
    setShadowSoftness(value){if(!Number.isFinite(value)||value<0)throw Error('shadow softness must be finite and nonnegative');for(const light of lights)light.shadow.setSoftness(value);shadowSoftness=value;status.shadowSoftness=value;},
    setShadowSampling(value){validateShadowSampling(value);for(const light of lights)light.shadow.setSampling(value);shadowSampling=value;status.shadowSampling=value;},
    setShadowQuality(value){
      const next=validateShadowQuality({resolution:shadowResolution,blockerSamples,filterSamples,...value},device.limits);
      if(disposed)throw Error('hybrid lighting disposed');
      if(next.resolution===shadowResolution&&next.blockerSamples===blockerSamples&&next.filterSamples===filterSamples)return;
      shadowResolution=next.resolution;blockerSamples=next.blockerSamples;filterSamples=next.filterSamples;
      Object.assign(status,{shadowResolution,blockerSamples,filterSamples});
      if(lights.every(light=>typeof light.shadow.setQuality==='function')){for(const light of lights)light.shadow.setQuality(next);valid=false;}
      else requestRebuild();
    },
    whenRebuilt(){return rebuildTask??(receiverRequest?receiverTask:receiverError?Promise.reject(Error(receiverError)):status.error?Promise.reject(Error(status.error)):Promise.resolve());},
    retryRebuild(){if(disposed)throw Error('hybrid lighting disposed');if(receiverError){prepareSurfaceMaterials();return receiverTask;}requestRebuild();return rebuildTask;},
    setQuadrature,setPointCount(value){setQuadrature(value);},setPointSampling(value){setQuadrature(pointCount,value);},
    setPointEvaluationBudget(value){
      validateSourceEvaluationBudget(value);if(disposed)throw Error('hybrid lighting disposed');
      pointEvaluationBudget=value;budgeted.value=value>0;evaluatedSources.value=sourceEvaluationCount(pointCount,value,pointSampling);
    },
    // Host restores these controls for both routes. Record but never pretend
    // they affect point surfaces; the prototype UI marks them inapplicable.
    setReceiverSpacing(value){status.receiverSpacingRequested=value;},setSurfaceReconstruction(value){status.surfaceReconstructionRequested=value;},setEditing(){},
    debugState(){return {...status,particleSurfaceActive:Boolean(useParticleDistVolume.value&&surfaceOn.value),useParticleDistVolume:Boolean(useParticleDistVolume.value),surfaceOn:Boolean(surfaceOn.value),smokeEnvironmentBlur,angularPattern,angularRotation,shadowEdgeFilter,surfaceEnabled,smokeShadowSteps,smokeShadowResolution,smokeShadowFilter,smokeShadowFilterAngle,smokeShadowFilterTaps,smokeShadowMediumResolution,smokeShadowWork:smokeShadowWork({steps:smokeShadowSteps,resolution:smokeShadowResolution,filter:smokeShadowFilter,angleDegrees:smokeShadowFilterAngle,tapsPerAxis:smokeShadowFilterTaps,count:pointCount}),mediumExtinction:smokeShadowSteps?'radial-prefix-atlas':'omitted',shadowCasterLevel:casterScene.debugState().level,casters:casterScene.debugState(),shadowImplementation:comparison.implementation,shadowGrain:comparison.grain,shadowWorldCellSize:comparison.worldCellSize,pointSampling,pointEvaluationBudget,pointSelection:pointEvaluationBudget?'cyclic-complementary':pointSampling,evaluatedPointCount:surfaceEnabled?sourceEvaluationCount(pointCount,pointEvaluationBudget,pointSampling):0,capturedPointCount:surfaceEnabled?pointCount:0,gain,sourceTransform,sourceSoftness,smokeMode,surfaceScattering,surfaceGain:surfaceGain.value,frame,shadows:lights.map(l=>l.shadow.debugState())};},
    canRender(){if(lightingRequested)return !disposed;const source=prototype.sceneVolumeSourceField();return !disposed&&valid&&source.status==='encoded'&&source.generation===frame?.generation&&source.frame===frame?.frame;},
    readback(options){if(!gather)throw new Error('hybrid not encoded');return gather.readback(options);},
    readPointRegions(){if(!surfaceEnabled)throw Error('surface lighting disabled');if(!valid)throw Error('hybrid source not current');return points.readback();},
    dispose(){
      valid=false;disposed=true;cancelReceivers();prototype.setSceneSourceFrameConsumer(null);prototype.setSceneDistributedLightFrame(null);prototype.setSceneEnvironmentTexture?.(null,0);forwardedParticleEnv=false;
      const cleanup=()=>{
        distFluenceNode.value=makeDistExternal(distBlackTexture,1,1);distFluxDirNode.value=makeDistExternal(distBlackTexture,1,1);distBlackTexture.destroy?.();
        releaseProxyAdapter?.();
        restoreMaterials();
        releasePoints();gather?.destroy();exteriorLight.destroy();casterScene.dispose();smokeEnvironment.dispose();
      };
      if(rebuildTask)return rebuildTask.then(cleanup,cleanup);
      const finish=()=>{cleanup();rebuild?.hold(false);};
      if(receiverTask)return receiverTask.then(finish,finish);
      finish();
    },
  };
}
