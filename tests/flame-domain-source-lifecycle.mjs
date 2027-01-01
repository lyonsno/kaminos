// kaminos-test: node
import {resolveSceneMembershipTopology} from '../src/scene-membership-history.mjs';
import {sceneContext,runInSceneContext,composePageMembershipBatch} from './helpers/scene-context.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from '../lib/three.core.js';
import {normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,effectiveFlameDomainControls} from '../src/scene-flame-emitter.mjs';
import {primaryAuthoredFlameSource} from '../src/page/shared.mjs';
import {publishStage} from '../src/workbench-state/stage.mjs';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const grab=name=>{const start=html.indexOf(`function ${name}(`);assert.ok(start>=0,name);const line=html.slice(start).split('\n')[0];return (html.slice(start-6,start)==='async '?'async ':'')+(line.endsWith('}')?line:html.slice(start,html.indexOf('\n}',start)+2));};
// The stage takes an object once, and each fixture here builds its own, so it gets one that reads the current fixture's.
let current;
const fromCurrent=name=>new Proxy({},{get:(_,key)=>{const value=current[name][key];return typeof value==='function'?value.bind(current[name]):value;}});
publishStage({workingScene:fromCurrent('workingScene')});
function fixture(family='ring'){
 const c={isSceneItemVisible:()=>true,THREE,structuredClone,normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,effectiveFlameDomainControls,readVolumeControls:()=>({resolution:64,gridHeightRatio:2}),
 scene:new THREE.Scene(),FLAME_EMITTER_TYPE:'flame-emitter',sceneObjects:[],sceneGroups:[],sceneCameras:null,scenePlacementTools:null,
 activeSceneComposition:{},activeSceneFieldId:'flame-field',activeSceneObjectId:null,viewportHelpersVisible:true,viewportDisplay:{domains:true,domainOpacity:.82,domainWidth:1,emitters:true,emitterWidth:1,emitterOpacity:.82},styleHelperLines(){},styleSimulationDomainGuide(){},selectionCaptureSuspended:false,
 FLAME_EMITTER_ID:'flame-emitter',flameDomainTranslation:[0,0,0],flameDomainScale:1,flameDomainFollowSource:true,flameDomainDraft:null,flameDomainProxy:null,flameDomainGuide:null,
 transformControls:null,document:{getElementById:()=>null},window:{__kaminosVolumeEmitterReceipt:{effective:{family}}},setInfo(){},volumePrimitivesInFlameDomain:()=>[],applyFlameEmitterPose(){throw Error('analytic source must not be invoked');},
 authoredFlamePresent:true,flameEmitterPose:{position:[0,-.76,0],rotation:[0,0,0],scale:[1,1,1]},flameEmitterInjectionSuspended:false,
 volumePrototype:{relocateOrdinaryDomain(){}},isFireLightFieldRoute:()=>true,disposeObjectTree(){},sceneSelectionMembers:()=>[],syncAuthoredFlameSources(){},pruneSceneGroups(){},pruneSceneSelection(){},renderSceneObjectList(){},updateTransformInspector(){},setSceneSelection(){},ensureGroupTarget(){},applySceneObjectTransformState(o,p){o.position.fromArray(p.position);o.scale.fromArray(p.scale);}};
 c.resolveSceneMembershipTopology=resolveSceneMembershipTopology;c.readSelectionMembership=()=>({objects:[],liveIds:[],groups:[]});sceneContext(c);current=c;c.primaryAuthoredFlameSource=primaryAuthoredFlameSource;vm.runInContext(['flameDomainTopY','acceptedFlameDomainPose','checkedFlameDomainPose','domainTransformForPose','refreshFlameDomainPreview','writeFlameDomainPreview','setFlameDomainTranslation','settleAuthoredFlameDomain','writeAuthoredFlameEmitterPose','projectAuthoredFlameSourceControls','ensureAuthoredFlameEmitter','writeSelectionMembership'].map(grab).join('\n'),c);return c;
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
