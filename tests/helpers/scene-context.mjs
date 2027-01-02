import {sceneObjectTransformState as sharedSceneObjectTransformState, applySceneObjectTransformState as sharedApplySceneObjectTransformState, getMaterialStateForObject as sharedGetMaterialStateForObject, applyMaterialStateToObject as sharedApplyMaterialStateToObject} from '../../src/scene-object-state.mjs';
import {createSceneMaterials} from '../../src/scene-material-recipes.mjs';
import {sceneMaterialPrograms} from '../../src/scene-material-programs.mjs';
import {ASH_OBJECT_TYPE} from '../../ash/scene-record.mjs';
import {ASH_SOURCE_TYPE} from '../../ash/source-object.mjs';
import {ashMembershipEntry} from '../../ash/history-record.mjs';
import {createAuthoredFlameFeature} from '../../src/authored-flame-feature.mjs';
import {createKilnRecipeStore} from '../../src/inference-kiln-selection.mjs';
import {FIRE_RENDER_DEFAULTS} from '../../src/scene-fire-render-settings.mjs';
import {createSceneBloom,checkedSceneBloom} from '../../src/scene-bloom.mjs';
import {checkedBurnAppearance} from '../../src/scene-burning-settings.mjs';
import {promptReliefRecord,PROMPT_RELIEF_SOURCE} from '../../src/inference-kiln-record.mjs';
import {assertSceneSourcesReloadable} from '../../src/scene-persistence-core.js';
import {duplicateSceneRecord,placeSceneDuplicate} from '../../src/scene-duplicate.mjs';
import vm from 'node:vm';
import {FIRE_UNIT_TYPE,checkedFireUnitPose} from '../../src/fire-unit-record.mjs';
import {checkedAssembly,assemblySelection} from '../../src/scene-assembly.mjs';
import {createSceneAOState} from '../../src/scene-ao-state.mjs';
import {createSceneRecordOperations} from '../../src/scene-record-operations.mjs';
import {registerAuthoredSceneObject,restoreAuthoredSceneRecord} from '../../src/scene-authored-runtime.mjs';
import {createSceneDocumentSession} from '../../src/scene-document-session.mjs';
import {createSceneLoadRequests} from '../../src/scene-load-generation.mjs';
import {planSceneRestore} from '../../src/scene-persistence-core.js';
import {compositionRestoreUrl,savedSceneLocation} from '../../src/scene-authoring.mjs';
import {readOwnerExperimentAddress,sceneOwnerExperimentAddress} from '../../src/owner-experiment-entry.mjs';
import {readFileSync} from 'node:fs';
import {releasePreparedRoot} from '../../src/scene-asset-preparation.mjs';
import {releaseInitialBeautyLevels} from '../../src/scene-lod-budget.mjs';
import {createSceneFlamePlacement} from '../../src/scene-flame-placement.mjs';
import {effectiveFlameDomainControls} from '../../src/scene-flame-emitter.mjs';

const page=readFileSync(new URL('../../index.html',import.meta.url),'utf8');
const recordStart=page.indexOf('const sceneRecords = createSceneRecordOperations(');
const recordEnd=page.indexOf('\n});',recordStart)+4;
if(recordStart<0||recordEnd<recordStart)throw Error('Missing production scene-record installation');
const recordInstallation=page.slice(recordStart,recordEnd).replace('const sceneRecords =','globalThis.sceneRecords =');

const interactionFunctions=['sceneSelectionFieldIds','currentBeautyFrameOptions','interactiveSceneRoots','prepareSceneNavigationRoot'].map(name=>{
  const start=page.indexOf('function '+name+'('),end=page.indexOf('\n}',start)+2;
  if(start<0||end<start)throw Error('Missing production '+name);
  return page.slice(start,end);
}).join('\n');

// Domain-unit fixture adapter. These tests deliberately stub the scene service
// while exercising extracted page consumers. Ownership/integration tests use
// createWorkingScene itself; this double is not evidence for its invariants.
export function sceneContext(context, options) {
  Object.assign(context,{duplicateSceneRecord,placeSceneDuplicate});
  context.sceneWorkerRequested ??= false;
  context.activeSceneComposition ??= null;
  Object.assign(context,{sharedSceneObjectTransformState, sharedApplySceneObjectTransformState, sharedGetMaterialStateForObject, sharedApplyMaterialStateToObject});
  context.registerAuthoredSceneObject??=registerAuthoredSceneObject;
  context.restoreAuthoredSceneRecord??=restoreAuthoredSceneRecord;
  context.FIRE_UNIT_TYPE??=FIRE_UNIT_TYPE;context.checkedFireUnitPose??=checkedFireUnitPose;context.authoredFireUnits??=new Map();
  context.sceneMaterials??=createSceneMaterials({entries:()=>context.workingScene?.objects??[],definitions:sceneMaterialPrograms});
  context.restoreSceneReflectionSettings??=()=>{};
  context.ashMembershipEntry??=ashMembershipEntry;
  context.ASH_OBJECT_TYPE??=ASH_OBJECT_TYPE;context.ASH_SOURCE_TYPE??=ASH_SOURCE_TYPE;
  context.authoredAsh??=new Map();context.ashEditTargets??=new Set();
  context.captureAuthoredAsh??=async()=>{for(const ash of context.authoredAsh.values())await ash.checkpoint();};
  // Page-consumer fixture projection only. Runtime lifetime tests instantiate
  // createAuthoredWaterFeature directly; these old fields describe domain inputs.
  if(!context.waterFeature){
    const water={};
    for(const [field,legacy] of Object.entries({setup:'localLiquidSetup',host:'localLiquidHost',failure:'localLiquidFailure',generation:'localLiquidGeneration',paused:'localLiquidPaused'}))
      Object.defineProperty(water,field,{get:()=>context[legacy]??null,set:value=>{context[legacy]=value;}});
    water.render=options=>context.localLiquidHost?.render(options);
    water.fail=error=>{context.localLiquidFailure=String(error?.message||error);context.localLiquidHost?.dispose();context.localLiquidHost=null;};
    water.isLoading=()=>context.localLiquidHostMount?.isLoading()??false;
    water.clear=()=>{context.localLiquidHost?.dispose();context.localLiquidHost=null;context.localLiquidSetup=null;context.localLiquidFailure=null;context.localLiquidPaused=false;context.localLiquidGeneration=(context.localLiquidGeneration??0)+1;};
    water.sync=()=>{context.localLiquidHost?.setEmitters?.(context.localLiquidEmitterState?.().emitters??[]);context.localLiquidHost?.setSetup?.(context.localLiquidSetup);};
    water.setPaused=value=>{context.localLiquidPaused=Boolean(value);context.localLiquidHost?.setPaused(value);return context.localLiquidPaused;};
    context.waterFeature=water;
  }
  context.deviceRecoveryHeld??=()=>false;
  context.window??={};
  context.fireLightFieldRouteParams??=()=>new URLSearchParams();
  context.fireShadowSceneRoute??=()=>({});
  context.syncSceneRadianceRoute??=async()=>{};
  context.URLSearchParams??=URLSearchParams;
  context.retireSceneFlame??=()=>context.flameFeature.clear();
  context.restoreSceneFlame??=options=>context.flameFeature.restore(options);
  context.flameFeature??=createAuthoredFlameFeature({present:!!context.activeSceneComposition||!!context.volumePrototype?.isActive?.()&&!!context.isFireLightFieldRoute?.(),runtime:()=>context.volumePrototype,composed:()=>!!context.activeSceneComposition,visible:()=>context.isSceneItemVisible?.('flame-field')??true});
  // These scene-unit fixtures do not allocate World or its visual overlay.
  context.volumePrototype??=null;context.worldSmokeGuide??=null;context.waterDomainProxy??=null;context.worldSmokeOverlayMode??='off';
  context.refreshWorldSmokeOverlay??=()=>({mode:'off'});
  context.refreshVolumeReadout??=()=>{};
  context.sceneBurning??=null;
  context.worldSourceSupplyEnabled??=()=>{const c=context.readVolumeControls?.()??{};return c.worldSmoke==='on'&&c.emitterSourceLaw==='immersed-source';};
  context.checkedBurnAppearance??=checkedBurnAppearance;
  context.createKilnRecipeStore??=createKilnRecipeStore;
  // This domain fixture does not assemble the Rendering panel. Its controls
  // are exercised by their owner tests and the native saved-kiln consumer.
  context.readFireRendering??=()=>structuredClone(FIRE_RENDER_DEFAULTS);
  context.restoreFireRendering??=()=>{};
  context.promptEditTargets??=new Set();
  context.checkedSceneBloom??=checkedSceneBloom;context.bloomControls??=null;
  context.sceneBloom??=createSceneBloom({rebuild(){},redraw(){}});
  context.sceneAO ??= createSceneAOState();
  context.promptReliefRecord??=promptReliefRecord;context.PROMPT_RELIEF_SOURCE??=PROMPT_RELIEF_SOURCE;context.assertSceneSourcesReloadable??=assertSceneSourcesReloadable;
  context.sceneComponents ??= null;
  context.sceneBeautyLods ??= null;
  context.sceneNavigation ??= null;
  context.polyEdit ??= null;
  context.renderer ??= null;
  context.sceneGiProxies ??= {};
  context.sceneGiProxies.get ??= () => null;
  context.checkedAssembly??=checkedAssembly;context.assemblySelection??=assemblySelection;context.assemblyEditing??=null;
  context.syncAssemblyGuides??=()=>{};context.syncAssemblyPresentation??=()=>{};
  context.selectedFlameControlEntry??=()=>context.selectedSceneObjectEntry?.()??(context.workingScene?.activeObjectId?{id:context.workingScene.activeObjectId,type:'flame-emitter'}:null);
  context.sceneLightingPreparation ??= null;
  context.sceneGeometryPreview ??= null;
  context.sceneArrivalState ??= {coarsePresented:false};
  context.activeSceneStandIns ??= new Map();context.coarseSceneGroups ??= [];
  // These domain fixtures do not download assets. Preparation and resource
  // lifetime are exercised by the real pool/lifecycle tests and native scene.
  context.prepareSavedSceneAssets ??= async()=>null;
  context.releasePreparedRoot ??= releasePreparedRoot;
  context.releaseInitialBeautyLevels ??= releaseInitialBeautyLevels;
  // Domain fixtures do not prepare GPU environments; loading behavior has its own tests.
  context.environmentLoader ??= {holdFull:()=>()=>{},releaseFull(){}};
  context.requestAnimationFrame ??= fn=>fn();
  context.setTimeout ??= fn=>fn();
  if(context.document){context.document.body ??= {dataset:{}};context.document.body.dataset ??= {};}
  if (!context.workingScene) {
    context.sceneObjects ??= [];
    context.sceneGroups ??= [];
    context.sceneSelection ??= {ids:[],activeId:null};
    const retained=context.retainedSceneMembershipObjects ?? new Map();
    const disposers=context.retainedSceneMembershipDisposers ?? new WeakMap();
    const service={
      get objects(){return context.sceneObjects;},
      get groups(){return context.sceneGroups;},
      get selection(){return context.sceneSelection;},
      selectableIds(fields=[]){return new Set([...service.objects.map(row=>row.id),...service.groups.map(group=>'@group:'+group.id),...fields]);},
      get activeObjectId(){return context.activeSceneObjectId??null;},
      get activeGroupId(){return context.activeSceneGroupId??null;},
      get activeFieldId(){return context.activeSceneFieldId??null;},
      get generation(){return context.sceneMutationToken??0;},
      find:id=>context.sceneObjects.find(row=>row.id===id),
      findRoot:root=>context.sceneObjects.find(row=>row.object===root),
      replaceObjects:rows=>context.sceneObjects=rows,
      put(record,{index=null}={}){context.sceneObjects=context.sceneObjects.filter(row=>row.id!==record.id);context.sceneObjects.splice(index??context.sceneObjects.length,0,record);return record;},
      forget(id){const row=service.find(id);context.sceneObjects=context.sceneObjects.filter(row=>row.id!==id);return row;},
      move(id,index){return service.put(service.find(id),{index});},
      reorder:ids=>context.sceneObjects=ids.map(service.find),
      setGroups(rows){context.sceneGroups=structuredClone(rows);for(const row of context.sceneObjects){row.groupId=rows.find(g=>g.objectIds.includes(row.id))?.id??null;if(row.object?.userData?.kaminosSceneObject)row.object.userData.kaminosSceneObject.groupId=row.groupId;}},
      updateGroup(id,patch){const group=context.sceneGroups.find(g=>g.id===id);Object.assign(group,patch);return group;},
      pruneGroups(){service.setGroups(context.sceneGroups.map(g=>({...g,objectIds:g.objectIds.filter(id=>service.find(id))})).filter(g=>g.objectIds.length));},
      select(ids,activeId=ids.at(-1)??null){context.sceneSelection={ids:[...ids],activeId};context.activeSceneFieldId=['flame-field','water-field'].includes(activeId)?activeId:null;context.activeSceneGroupId=activeId?.startsWith('@group:')?activeId.slice(7):null;context.activeSceneObjectId=context.activeSceneFieldId||context.activeSceneGroupId?null:activeId;},
      pruneSelection({fields=[]}={}){const ids=context.sceneSelection.ids.filter(id=>service.find(id)||context.sceneGroups.some(g=>'@group:'+g.id===id)||fields.includes(id));service.select(ids,ids.includes(context.sceneSelection.activeId)?context.sceneSelection.activeId:ids.at(-1)??null);},
      clearSelection(){service.select([]);},
      clearMembership(){context.sceneObjects=[];context.sceneGroups=[];service.clearSelection();},
      invalidateArrivals(){return context.sceneMutationToken=(context.sceneMutationToken??0)+1;},
      arrival(){const generation=service.generation;return {isCurrent:()=>service.generation===generation,assertCurrent(){if(service.generation!==generation)throw Error('Scene changed while preparing the asset');}};},
      retain(row,dispose){retained.set(row.id,row);if(dispose)disposers.set(row.object,dispose);},
      retained:id=>retained.get(id),retainedObjects:()=>[...retained.values()],
      releaseUnreferenced(referenced,dispose){for(const [id,row] of retained){if(referenced(id))continue;retained.delete(id);const release=disposers.get(row.object)||dispose;disposers.delete(row.object);if(!context.sceneObjects.some(item=>item.id===id&&item.object===row.object))release(row.object,row);}},
    };
    context.workingScene=service;
  }
  context.sceneMembership ??= {
    admit: (record,options) => context.workingScene.put(record,options),
    retainForHistory(id,target){context.compoundRetentionTargets?.set(id,target);},
    clearHistoryTargets(){for(const id of context.sceneMembershipEditTargets??[])context.scenePlacementTools.edits.unregister(id);context.sceneMembershipEditTargets?.clear();context.compoundRetentionTargets?.clear();},
  };
  context.sceneMembershipBatch ??= {clearHistoryTargets(){},attachHistory(){}};
  if (!context.flamePlacement) {
    let placementReady = false;
    const seedPose = Array.isArray(context.flameEmitterPose?.position) ? context.flameEmitterPose : undefined;
    const seedTranslation = Array.isArray(context.flameDomainTranslation) && context.flameDomainTranslation.length === 3 ? context.flameDomainTranslation : undefined;
    const seedScale = typeof context.flameDomainScale === 'number' && context.flameDomainScale > 0 ? context.flameDomainScale : undefined;
    context.flamePlacement = createSceneFlamePlacement({
      initialEmitterPose: seedPose,
      initialDomainTranslation: seedTranslation,
      initialDomainScale: seedScale,
      initialFollowSource: context.flameDomainFollowSource,
      initialDomainDraft: Array.isArray(context.flameDomainDraft?.position) ? context.flameDomainDraft : null,
      initialInjectionSuspended: context.flameEmitterInjectionSuspended,
      onStateChange(snapshot) {
        if (!placementReady) return;
        context.flameEmitterPose = snapshot.emitterPose;
        context.flameDomainTranslation = snapshot.domainTranslation;
        context.flameDomainScale = snapshot.domainScale;
        context.flameDomainFollowSource = snapshot.followSource;
        context.flameDomainDraft = snapshot.domainDraft;
        context.flameEmitterInjectionSuspended = snapshot.injectionSuspended;
      },
      hasRuntimeDomainRelocator: () => typeof context.volumePrototype?.relocateOrdinaryDomain === 'function'
        || (typeof context.setFlameDomainTranslation === 'function' && !String(context.setFlameDomainTranslation).includes('flamePlacement.relocateDomain')),
      relocateRuntimeDomain: (translation, scale) => context.volumePrototype?.relocateOrdinaryDomain?.(translation, context.volumePrimitivesInFlameDomain?.() ?? [], scale),
      relocateDomainHook: (translation, scale) => {
        if (typeof context.setFlameDomainTranslation === 'function' && !String(context.setFlameDomainTranslation).includes('flamePlacement.relocateDomain')) {
          return context.setFlameDomainTranslation(translation, scale);
        }
        return context.flamePlacement.relocateDomain(translation, scale);
      },
      hasRuntimeEmitterWriter: () => typeof context.applyFlameEmitterPose === 'function'
        || (typeof context.writeAuthoredFlameEmitterPose === 'function' && !String(context.writeAuthoredFlameEmitterPose).includes('flamePlacement.writeEmitterPose')),
      applyRuntimeEmitterPose: (pose, options) => context.applyFlameEmitterPose?.(pose, options),
      writeEmitterPoseHook: (pose, id) => {
        if (typeof context.writeAuthoredFlameEmitterPose === 'function' && !String(context.writeAuthoredFlameEmitterPose).includes('flamePlacement.writeEmitterPose')) {
          return context.writeAuthoredFlameEmitterPose(pose, id);
        }
        return context.flamePlacement.writeEmitterPose(pose, id);
      },
      readEmitterReceipt: () => context.window?.__kaminosVolumeEmitterReceipt ?? null,
      readDomainShape: () => (context.effectiveFlameDomainControls ?? effectiveFlameDomainControls)(context.readVolumeControls?.() ?? {}, context.volumePrototype),
      isAuthoredFlamePresent: () => context.authoredFlamePresent ?? true,
      isWorldSourceSupplyEnabled: () => Boolean(context.worldSourceSupplyEnabled?.()),
      isSourceInsideWorld: pose => Boolean(context.flameSourceInsideWorld?.(pose)),
      countFlameSources: () => (context.workingScene?.objects ?? context.sceneObjects ?? []).filter(record => record.type === (context.FLAME_EMITTER_TYPE ?? 'flame-emitter')).length,
      primarySource: () => (typeof context.primaryAuthoredFlameSource === 'function' ? context.primaryAuthoredFlameSource() : null),
      findSource: id => (context.workingScene?.objects ?? context.sceneObjects ?? []).find(record => record.id === id) ?? null,
      isSourceEntry: entry => entry?.type === (context.FLAME_EMITTER_TYPE ?? 'flame-emitter'),
      readSourcePose: entry => (context.sceneObjectTransformState ?? sharedSceneObjectTransformState)(entry.object),
      writeSourcePose: (entry, pose) => (context.applySceneObjectTransformState ?? sharedApplySceneObjectTransformState)(entry.object, pose),
      projectSourceControls: entry => context.projectAuthoredFlameSourceControls?.(entry),
      ensureEmitter: () => context.ensureAuthoredFlameEmitter?.(),
      syncSources: () => context.syncAuthoredFlameSources?.(),
      readLocalPrimitives: () => (typeof context.volumePrimitivesInFlameDomain === 'function' ? context.volumePrimitivesInFlameDomain() : []),
      refreshPreview: () => context.refreshFlameDomainPreview?.(),
      reportInfo: message => context.setInfo?.(message),
      renderObjectList: () => context.renderSceneObjectList?.(),
    });
    placementReady = true;
  }
  const result=vm.createContext(context,options);
  vm.runInContext(interactionFunctions,result);
  if(!context.sceneRecords){context.createSceneRecordOperations=createSceneRecordOperations;vm.runInContext(recordInstallation,result);}
  if(!context.sceneDocument)composePageDocumentSession(result);
  return result;
}

// Install the actual page's document owner and its explicit adapters. Legacy
// fixture fields seed initial state only; production has no mutable flag aliases.
export function composePageDocumentSession(context) {
  context.createSceneDocumentSession=createSceneDocumentSession;
  context.sceneLoadRequests??=context.workingScene?.loads??createSceneLoadRequests();
  context.planSceneRestore??=planSceneRestore;
  context.compositionRestoreUrl??=compositionRestoreUrl;
  context.savedSceneLocation??=savedSceneLocation;
  context.sceneOwnerExperimentAddress??=sceneOwnerExperimentAddress;
  context.readOwnerExperimentAddress??=readOwnerExperimentAddress;
  context.authoringWorkspace??=null;
  context.isCompositionAuthoring??=()=>false;
  context.FLAME_EMITTER_TYPE??='flame-emitter';
  context.setInfo??=()=>{};
  context.grBrowseScenes??=()=>{};
  context.URL??=URL;context.URLSearchParams??=URLSearchParams;
  context.location??={};context.location.origin??='http://localhost:9000';
  context.location.href??=context.location.origin+'/'+(context.location.search??'')+(context.location.hash??'');
  context.history??={replaceState(_state,_title,url){context.location.href=String(url);}};
  const a=page.indexOf('let sceneDocumentFrameHolds ='),b=page.indexOf('\nconst sceneDocument =',a);
  if(a<0||b<a)throw Error('Missing production document-session installation');
  if(!context.createPageSceneDocumentSession)vm.runInContext(page.slice(a,b),context);
  context.sceneDocument=context.createPageSceneDocumentSession({filename:context.currentSceneFile??null,blocked:context.sceneSaveBlockedByFailedRestore??false});
  return context.sceneDocument;
}

export function runInSceneContext(code, context, options) {
  return vm.runInContext(code,sceneContext(context),options);
}

// Domain-unit composition: exercise the imported compound algorithm with the
// production page's domain adapters. Root lifecycle stays an explicit fixture;
// working-scene/Workbench integration tests exercise real retention separately.
export async function composePageMembershipBatch(context, html) {
  const {createSceneMembershipBatch}=await import('../../src/scene-membership-batch.mjs');
  sceneContext(context);
  context.createSceneMembershipBatch=createSceneMembershipBatch;
  context.serializeSceneObject??=row=>structuredClone({...row,object:undefined});
  context.isReloadableSceneObjectRecord??=()=>true;
  context.serializeSceneGroups??=()=>structuredClone(context.workingScene.groups);
  context.normalizeFlameDomainTranslation??=value=>value;
  context.normalizeFlameDomainScale??=value=>value;
  context.canDuplicateObject??=()=>false;
  context.createSceneGroupForObjects??=()=>{};
  context.ensureGroupTarget??=()=>{};
  context.clearActiveSceneObjectSelection??=()=>context.setSceneSelection([],null);
  context.sceneMembership.reconstruct??=async record=>{
    const entry=context.workingScene.retained(record.id);
    if(entry){context.workingScene.put(entry);context.setSceneObjectMounted?.(entry,true);}
    else await context.addSceneObjectFromSource(record);
    return context.workingScene.find(record.id);
  };
  for(const name of ['createPageSceneMembershipBatch','applyCompoundSceneRecord','restoreCompoundSceneContext']){
    const a=html.indexOf('function '+name+'('),b=html.indexOf('\n}',a)+2;
    if(a<0||b<a)throw Error('Missing production '+name);
    vm.runInContext(html.slice(a,b),context);
  }
  context.sceneMembershipBatch=context.createPageSceneMembershipBatch();
  return context.sceneMembershipBatch;
}

// Page lifecycle/domain composition. This adapter does not claim ownership
// invariants; the lifecycle and preview tests use the real working-scene owner.
export async function composePageSceneLifecycle(context,html){
 const {createSceneLifecycle}=await import('../../src/scene-lifecycle.mjs');sceneContext(context);
 context.workingScene.loads??=context.sceneLoadRequests;
 context.VOLUME_PRIMITIVE_SCHEMA??='kaminos.volume-primitives.v0';
 context.setVolumePrimitivesState??=value=>{context.volumePrimitives=value;};
 context.workingScene.suspendedObjects??=()=>[];
 context.workingScene.discardSuspendedMembership??=()=>null;
 for(const name of ['setSceneObjectMounted','setSceneGroupsFromRecords','setSceneSelection','setActiveSceneObject','setActiveSceneGroup'])context[name]??=()=>{};
 context.createSceneLifecycle=createSceneLifecycle;
 const a=html.indexOf('function createPageSceneLifecycle('),b=html.indexOf('function loadTexture(',a);
 const c=html.indexOf('function restoreLoadedSceneRecord('),d=html.indexOf('async function loadSceneObjects(',c);
 if(a<0||b<a||c<0||d<c)throw Error('Missing production scene lifecycle adapters');
 vm.runInContext(html.slice(c,d),context);
 vm.runInContext(html.slice(a,b).replace('const sceneLifecycle=createPageSceneLifecycle();',''),context);
 context.sceneLifecycle=context.createPageSceneLifecycle();return context.sceneLifecycle;
}

// These tests execute the water arm of the native scene frame in a VM.
// Stop at the arm's matching indentation, independent of its outer render wrappers.
export function nativeWaterFrameArm(source) {
  const frame=source.slice(source.indexOf('function drawSceneFrame()'));
  const match=frame.match(/^([ \t]*)if \(waterFeature\.host\) \{[\s\S]*?^\1\}(?= else|\s*$)/m);
  if (!match) throw Error('Native scene frame water branch was not found');
  return match[0];
}
