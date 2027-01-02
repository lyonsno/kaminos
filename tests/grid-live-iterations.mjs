// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';import {createFlameAuthoring} from '../src/flame-authoring.mjs';import {volumeSettingsPresetControlValuesEqual} from '../src/volume-settings-preset-contract.mjs';
import {applyVolumeRangeSavedValue,setActiveCanonicalVolumeMacroPreset,setActiveVolumeRayBudgetPreset,setRoutedVolumeRayBudgetPreset} from '../src/page/volume.mjs';
import {readAdaptiveMaterialControls,ADAPTIVE_MATERIAL_FIELDS} from '../src/volume-adaptive-material-controls.mjs';
// The page writes the loaded preset's receipt through the volume module's setter; here it is the context's own.
const receiptSetter='function setActiveVolumeSettingsPresetReceipt(value){activeVolumeSettingsPresetReceipt=value;}';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const writer=html.slice(html.indexOf('function writeFlameSettingsState(state) {'),html.indexOf('function installFlameAuthoring()'));
const liveStart=html.indexOf('live:(key,value)=>{',html.indexOf('gridTuning:{'));
const live=html.slice(liveStart+'live:'.length,html.indexOf('\n      },\n      apply:patch=>',liveStart)+8);
function fixture(){
 const id='volume-pressure-solver-iterations',control={id,type:'range',min:'4',max:'240',step:'1',value:'12'},applied=[];
 const adaptive=Object.fromEntries(ADAPTIVE_MATERIAL_FIELDS.map(f=>[f.id,{value:f.value}]));
 const read=()=>({domControls:{...adaptive,[id]:{tagName:'INPUT',type:'range',value:Number(control.value),rawValue:control.value}},rendererControls:{},presentationControls:{'raymarch-smoke-presentation':{value:'on'}},volumeSceneRequested:'flame',source:null});
 const noop=()=>{};
 const ctx={scenePlacementTools:{edits:null},readAdaptiveMaterialControls,applyVolumeRangeSavedValue,setActiveCanonicalVolumeMacroPreset,setActiveVolumeRayBudgetPreset,setRoutedVolumeRayBudgetPreset,window:{},GRID_TUNING_FIELDS:[['pressureSolverIterations',id]],document:{getElementById:key=>key===id?control:null},volumePrototype:{validateGridControls:noop,setRaymarchSmokePresentationMode:mode=>({effectiveMode:mode})},supersedeVolumeRebuildHolds:noop,setVolumeControlValue:noop,updateVolumeControlLabels:noop,applyFlameEmitterPose:()=>applied.push(Number(control.value)),flameEmitterPose:{},syncRaymarchSmokePresentationControls:noop,volumeSettingsPresetControlValuesEqual,buildVolumeSettingsPreset:read,syncBurnerControls:noop,refreshVolumeReadout:noop,recordFlameSettingsProblems:noop,flameInspector:null,checkFlameSettingsState:x=>x};
 globalThis.window=ctx.window;vm.createContext(ctx);vm.runInContext(receiptSetter+writer+'\nvar live='+live+';',ctx);
 const edits=createSceneEdits({read:()=>({}),write:noop}),flame=createFlameAuthoring({edits,read,write:ctx.writeFlameSettingsState,check:x=>x});ctx.window.kaminosFlameAuthoring=flame;ctx.scenePlacementTools.edits=edits;
 return{control,applied,edits,flame,live:ctx.live,ctx};
}
test('production live writer rolls back backing-range substitution inside the current gesture',()=>{
 for(const value of [1,3,241]){const f=fixture();f.edits.begin('@flame-settings','Tune iterations');assert.throws(()=>f.live('pressureSolverIterations',value),/substituted/);assert.equal(f.control.value,'12','refused live edit restores all applied settings');assert.equal(f.applied.at(-1),12);assert.equal(f.edits.state().active.id,'@flame-settings');f.edits.commit();assert.equal(f.edits.state().undoCount,0);}
});
test('valid live iterations form one undoable gesture and unowned preview is refused',()=>{
 const f=fixture();f.edits.begin('@flame-settings','Tune iterations');f.live('pressureSolverIterations',7);f.live('pressureSolverIterations',8);f.edits.commit();assert.equal(f.control.value,'8');assert.equal(f.edits.state().undoCount,1);f.edits.undo();assert.equal(f.control.value,'12');f.edits.redo();assert.equal(f.control.value,'8');assert.throws(()=>f.flame.preview(f.flame.read()),/gesture|edit/);
});
test('production grid writer passes the named box join intact to runtime admission',()=>{
 const f=fixture(),accepted=new Error('admitted string join');
 f.ctx.GRID_TUNING_FIELDS.push(['worldSmokeJoin','volume-world-smoke-join']);
 f.ctx.volumePrototype.validateGridControls=patch=>{assert.equal(patch.worldSmokeJoin,'projected-donor');throw accepted;};
 const state=f.flame.read();state.domControls['volume-world-smoke-join']={tagName:'SELECT',type:'select-one',value:'projected-donor'};
 assert.throws(()=>f.ctx.writeFlameSettingsState(state),e=>e===accepted);
});
