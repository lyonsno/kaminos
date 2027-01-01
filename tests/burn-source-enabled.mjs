// kaminos-test: node
import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
import {primaryAuthoredFlameSource} from '../src/page/flame.mjs';
import {publishStage} from '../src/workbench-state/stage.mjs';
import {FIRE_DOMAIN_ID,fireControlOwner} from '../src/scene-fire-domain.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
// The page writes this state through the flame module's setters; in this context they write the context's own.
const flameSetters='function setFlameEmitterPose(value){flameEmitterPose=value;}';
const source=readFileSync(new URL('../index.html',import.meta.url),'utf8');
// The flame module reads the scene from the stage; it follows whichever fixture is running.
let page;publishStage({workingScene:{get objects(){return page.workingScene.objects;}}});
test('shared fire edit retains source enablement and rejects non-boolean state',()=>{
 const start=source.indexOf('function installAuthoringParameterEditing() {');
 const setup=source.slice(start,source.indexOf('  authoringControlSessions.push(sceneControlHistory);',start))+'}';
 const registrations=new Map(),entry={id:'flame-emitter',object:{userData:{kaminosSceneObject:{}}}};let updates=0;
 const context={isSceneItemVisible:()=>true,scenePlacementTools:{edits:{register:(id,api)=>registrations.set(id,api)}},sceneObjects:[entry],primaryAuthoredFlameSource,FLAME_EMITTER_ID:'flame-emitter',FLAME_EMITTER_TYPE:'flame-emitter',flameEmitterPose:{},writeAuthoredFlameEmitterPose:()=>updates++,window:{_kaminosDirty(){}}};
 page=sceneContext(context);vm.runInContext(setup+';installAuthoringParameterEditing();',context);
 const edit=registrations.get('@flame-source-enabled');assert.ok(edit,'shared fire enable edit must be registered');
 assert.equal(edit.read().enabled,true);assert.throws(()=>edit.check({enabled:'false'}),/boolean/);
 edit.write(edit.check({enabled:false}));assert.equal(edit.read().enabled,false);assert.equal(entry.object.userData.kaminosSceneObject.emissionEnabled,false);
 edit.write(edit.check({enabled:true}));assert.equal(edit.read().enabled,true);assert.equal(updates,2);
});
test('emitter compiler preserves a disabled source across ordinary pose/settings writes',()=>{
 const start=source.indexOf('  function applyVolumeEmitterFamilyRuntimeToCockpit('),end=source.indexOf('\n  applyFlameEmitterPose =',start);
 let requested;
 const context={isSceneItemVisible:()=>true,FIRE_DOMAIN_ID,fireControlOwner,readVolumeSettingsValues:()=>({domControls:{}}),syncAuthoredFlameSources(){},sceneObjects:[{id:'flame-emitter',object:{userData:{kaminosSceneObject:{}}},emissionEnabled:false}],primaryAuthoredFlameSource,FLAME_EMITTER_ID:'flame-emitter',FLAME_EMITTER_TYPE:'flame-emitter',authoredFlamePresent:true,flameEmitterPose:{},flameEmitterInjectionSuspended:false,flameDomainTranslation:[0,0,0],flameDomainScale:1,routeExternalEmitters:null,volumeEmitterRuntimeFrame:0,volumePrototype:{debugState:()=>({frameCount:0})},flamePoseInDomain:()=>true,effectiveFlameDomainControls:()=>({}),document:{getElementById:()=>({value:'analytic'})},performance:{now:()=>0},emitterCompilerControls:x=>x,flamePoseToDomain:x=>x,applyVolumeEmitterFamilyRuntime:input=>{requested=input;return {requested:{},effective:{}};},window:{},renderVolumeEmitterReceipt(){},ensureAuthoredFlameEmitter(){},structuredClone};
 page=sceneContext(context);vm.runInContext(flameSetters+source.slice(start,end)+';applyVolumeEmitterFamilyRuntimeToCockpit({emitterSourceLaw:"canonical"},{},{sourceEnabled:true});',context);
 assert.equal(requested.sourceEnabled,false,'disabled authored source must not be re-enabled by a pose write');
 context.sceneObjects[0].emissionEnabled=true;
 runInSceneContext('applyVolumeEmitterFamilyRuntimeToCockpit({emitterSourceLaw:"canonical"},{},{sourceEnabled:true});',context);assert.equal(requested.sourceEnabled,true);
});
