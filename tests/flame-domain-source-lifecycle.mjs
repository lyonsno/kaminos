// kaminos-test: node
import {resolveSceneMembershipTopology} from '../src/scene-membership-history.mjs';
import {sceneContext,runInSceneContext,composePageMembershipBatch} from './helpers/scene-context.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from '../lib/three.core.js';
import {flameDomainTopY,checkedFlameDomainPose,domainTransformForPose,primaryAuthoredFlameSource,projectAuthoredFlameSourceControls} from '../src/page/flame.mjs';
import {publishStage} from '../src/workbench-state/stage.mjs';
import {normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,effectiveFlameDomainControls} from '../src/scene-flame-emitter.mjs';
// The page writes this state through the flame module's setters; in this context they write the context's own.
const flameSetters='function assignFlameDomainTranslation(value){flameDomainTranslation=value;}function setFlameDomainScale(value){flameDomainScale=value;}function setFlameDomainFollowSource(value){flameDomainFollowSource=value;}';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const grab=name=>{const start=html.indexOf(`function ${name}(`);assert.ok(start>=0,name);const line=html.slice(start).split('\n')[0];return (html.slice(start-6,start)==='async '?'async ':'')+(line.endsWith('}')?line:html.slice(start,html.indexOf('\n}',start)+2));};
// The flame module reads the scene from the stage; it follows whichever fixture is running.
let page;publishStage({workingScene:{get objects(){return page.workingScene.objects;}}});
function fixture(family='ring'){
 const c={flameDomainTopY,checkedFlameDomainPose,domainTransformForPose,primaryAuthoredFlameSource,projectAuthoredFlameSourceControls,isSceneItemVisible:()=>true,THREE,structuredClone,normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,effectiveFlameDomainControls,readVolumeControls:()=>({resolution:64,gridHeightRatio:2}),
 scene:new THREE.Scene(),FLAME_EMITTER_TYPE:'flame-emitter',sceneObjects:[],sceneGroups:[],sceneCameras:null,scenePlacementTools:null,
 activeSceneComposition:{},activeSceneFieldId:'flame-field',activeSceneObjectId:null,viewportHelpersVisible:true,viewportDisplay:{domains:true,domainOpacity:.82,domainWidth:1,emitters:true,emitterWidth:1,emitterOpacity:.82},styleHelperLines(){},styleSimulationDomainGuide(){},selectionCaptureSuspended:false,
 FLAME_EMITTER_ID:'flame-emitter',flameDomainTranslation:[0,0,0],flameDomainScale:1,flameDomainFollowSource:true,flameDomainDraft:null,flameDomainProxy:null,flameDomainGuide:null,
 transformControls:null,document:{getElementById:()=>null},window:{__kaminosVolumeEmitterReceipt:{effective:{family}}},setInfo(){},volumePrimitivesInFlameDomain:()=>[],applyFlameEmitterPose(){throw Error('analytic source must not be invoked');},
 authoredFlamePresent:true,flameEmitterPose:{position:[0,-.76,0],rotation:[0,0,0],scale:[1,1,1]},flameEmitterInjectionSuspended:false,
 volumePrototype:{relocateOrdinaryDomain(){}},isFireLightFieldRoute:()=>true,disposeObjectTree(){},sceneSelectionMembers:()=>[],syncAuthoredFlameSources(){},pruneSceneGroups(){},pruneSceneSelection(){},renderSceneObjectList(){},updateTransformInspector(){},setSceneSelection(){},ensureGroupTarget(){},applySceneObjectTransformState(o,p){o.position.fromArray(p.position);o.scale.fromArray(p.scale);}};
 c.resolveSceneMembershipTopology=resolveSceneMembershipTopology;c.readSelectionMembership=()=>({objects:[],liveIds:[],groups:[]});page=sceneContext(c);globalThis.window=c.window;globalThis.document=c.document;vm.runInContext(flameSetters+['acceptedFlameDomainPose','refreshFlameDomainPreview','writeFlameDomainPreview','setFlameDomainTranslation','settleAuthoredFlameDomain','writeAuthoredFlameEmitterPose','ensureAuthoredFlameEmitter','writeSelectionMembership'].map(grab).join('\n'),c);return c;
}
test('cluster membership replay and domain resize never invoke analytic placement',async()=>{
 const c=fixture('cluster');c.detachSelectionMember=()=>{};await composePageMembershipBatch(c,html);await c.writeSelectionMembership({objects:[],groups:[],selection:{ids:[],activeId:null},domain:[0,0,0]});
 c.settleAuthoredFlameDomain({operation:'commit',after:{position:[1,2,0],rotation:[0,0,0],scale:[2,2,2]}});
 assert.equal(c.flameDomainScale,2);assert.equal(c.flameDomainFollowSource,false);
});
test('source-free field retains and reconstructs its own bounds for preview/cancel',()=>{
 const c=fixture();const emitter=new THREE.Object3D();c.scene.add(emitter);c.sceneObjects=[{id:'flame-emitter',object:emitter}];c.flameDomainGuide=new THREE.Box3Helper(new THREE.Box3());c.scene.add(c.flameDomainGuide);
 c.authoredFlamePresent=false;c.ensureAuthoredFlameEmitter();
 assert.ok(c.flameDomainGuide,'removing the source must retain the field outline');assert.equal(c.sceneObjects.length,0);
 // A source-free saved scene starts without any old helper.
 c.scene.remove(c.flameDomainGuide);c.flameDomainGuide=null;c.flameDomainTranslation=[.2,-.5,0];c.flameDomainScale=1.5;c.ensureAuthoredFlameEmitter();
 assert.ok(c.flameDomainGuide,'source-free reopening reconstructs the field outline');assert.equal(c.flameDomainGuide.visible,true);
 assert.deepEqual(c.flameDomainGuide.box.min.toArray(),[-1.3,-2,-1.5]);
 c.writeFlameDomainPreview({position:[0,1,0],rotation:[0,0,0],scale:[2,2,2]});assert.deepEqual(c.flameDomainGuide.box.min.toArray(),[-2,-3,-2]);
 c.writeFlameDomainPreview({position:[.2,1,0],rotation:[0,0,0],scale:[1.5,1.5,1.5]});c.flameDomainDraft=null;c.refreshFlameDomainPreview();assert.deepEqual(c.flameDomainGuide.box.min.toArray(),[-1.3,-2,-1.5]);
});
test('following a domain the runtime has moved does not ask it to move again',()=>{
 const log=[],c={flameDomainTranslation:[0,0,0],flameDomainFollowSource:true,flameDomainDraft:{},flameEmitterPose:{scale:[1,1,1]},
  writeAuthoredFlameEmitterPose:pose=>log.push(['pose',pose,[...c.flameDomainTranslation]]),refreshFlameDomainPreview:()=>log.push(['preview']),
  volumePrimitivesInFlameDomain:()=>['primitive',...c.flameDomainTranslation],volumePrototype:{relocateOrdinaryDomain:()=>log.push(['relocate'])}};
 vm.createContext(c);vm.runInContext(flameSetters+grab('followFlameDomain'),c);
 const translation=[1,2,3],answer=c.followFlameDomain(translation);assert.deepEqual([...answer],['primitive',1,2,3],'the primitives are read after the move');
 translation[0]=9;assert.deepEqual([...c.flameDomainTranslation],[1,2,3],'the page keeps its own copy');
 assert.equal(c.flameDomainFollowSource,false);assert.equal(c.flameDomainDraft,null);
 assert.deepEqual(log,[['pose',c.flameEmitterPose,[1,2,3]],['preview']]);
});
// The runtime puts its own translation back when the page's answer throws; the page has to agree with it again.
for(const [name,failing] of [['placing the source',{pose:1}],['redrawing the box',{preview:1}],['reading the primitives',{primitives:1}],['placing the source, twice',{pose:2}]])test('a follow that fails while '+name+' puts the page back and reports the first failure',()=>{
 const draft={position:[0,1,0]},placed=[],left={...failing},fail=step=>{if(left[step]>0){left[step]--;throw Error(step+' failed, '+left[step]+' left');}};
 const c={flameDomainTranslation:[4,5,6],flameDomainFollowSource:true,flameDomainDraft:draft,flameEmitterPose:{scale:[1,1,1]},
  writeAuthoredFlameEmitterPose(){fail('pose');placed.push([...c.flameDomainTranslation]);},refreshFlameDomainPreview(){fail('preview');},
  volumePrimitivesInFlameDomain(){fail('primitives');return [];}};
 vm.createContext(c);vm.runInContext(flameSetters+grab('followFlameDomain'),c);
 const [step,times]=Object.entries(failing)[0];
 assert.throws(()=>c.followFlameDomain([1,2,3]),{message:`${step} failed, ${times-1} left`});
 assert.deepEqual([...c.flameDomainTranslation],[4,5,6]);assert.equal(c.flameDomainFollowSource,true);assert.equal(c.flameDomainDraft,draft);
 if(times===1)assert.deepEqual(placed.at(-1),[4,5,6],'the source is placed in the box the page went back to');
});
test('shared ash settings are kept for a volume that does not exist yet',()=>{
 const shared=[],c={structuredClone,sceneAshAtmosphereSettings:{density:0},volumePrototype:null};vm.createContext(c);vm.runInContext(grab('keepSharedAshAtmosphere'),c);
 const next={density:1,color:[1,1,1]};c.keepSharedAshAtmosphere(next);assert.deepEqual(c.sceneAshAtmosphereSettings,next);
 next.color[0]=0;assert.equal(c.sceneAshAtmosphereSettings.color[0],1,'the page keeps its own copy');
 c.volumePrototype={setSharedAshAtmosphere:value=>shared.push(value)};c.keepSharedAshAtmosphere({density:2});assert.deepEqual(shared,[{density:2}]);
});
