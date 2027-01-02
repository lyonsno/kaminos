import {COMPOSITION_SCHEMA,normalizeComposition} from './scene-authoring.mjs';
import {authorFireObjects} from './scene-fire-domain.mjs';
import {FLAME_EMITTER_ID,FLAME_EMITTER_SOURCE,FLAME_EMITTER_TYPE,flamePoseFromImmersedControls} from './scene-flame-emitter.mjs';
import {checkedCameraView} from './scene-camera-views.mjs';
import {defaultLocalLiquidSetup,localLiquidInletPacket,normalizeLocalLiquidSetup} from './local-liquid-setup.mjs';
import {planWaterSource} from './local-liquid-scene-object.mjs';
import {resolveAuthoredWaterSampling} from './authored-water-drop.mjs';

export async function prepareFirstFlame(presetId,loader,ctx){
 if(!presetId)throw Error('Choose a saved immersed-source basin for the first flame');
 const builtinPreview=presetId==='@reactant-preview';
 const route={volume_light_field:'1',volume_light_field_scene_depth:'1',volume_light_field_test_scene:'0',volume_light_field_shadows:'1',volume_collision:'off'};
 const placeholderId='vsp-'+'0'.repeat(64);
 const initialComposition=normalizeComposition({
  schema:COMPOSITION_SCHEMA,
  flame:{presetId:builtinPreview?placeholderId:presetId,stationary:true,label:presetId},
  lightGainStops:0,
  route,
 });
 const values=await loader.prepare({
  composition:initialComposition,
  ...(builtinPreview?{presetRef:'@reactant-preview'}:{}),
 },ctx);
 const fb=values.source?.runtimeFallback;
 if(builtinPreview){
  if(!fb||typeof fb!=='object'||fb.requestedPresetRef!=='@reactant-preview'||!values.source?.presetId||(fb.effectivePresetId&&fb.effectivePresetId!==values.source.presetId))
   throw Error('Could not load the built-in Reactant preview');
 }else if(values.warning||fb||values.source?.presetId!==presetId){
  throw Error('Could not use the selected fire basin. '+(values.warning||fb?.warning||'Basin identity changed'));
 }
 const controls=values.settings.domControls;
 const val=id=>controls[id]?.rawValue??controls[id]?.value;
 if(val('volume-emitter-source-law')!=='immersed-source')throw Error('Choose an immersed-source basin for a placeable scene emitter');
 if(val('volume-pressure-solver')!=='converged-open-top'||val('volume-advection-scheme')!=='maccormack'||val('volume-time-step')!=='uniform')
  throw Error('Choose a converged open-top MacCormack basin with uniform time stepping');
 const effectivePresetId=values.source.presetId;
 const composition=builtinPreview
  ?normalizeComposition({schema:COMPOSITION_SCHEMA,flame:{presetId:effectivePresetId,stationary:true,label:values.source.label||'Reactant preview'},lightGainStops:0,route})
  :{...initialComposition,flame:{...initialComposition.flame,label:values.source.label||presetId}};
 const source={id:FLAME_EMITTER_ID,type:FLAME_EMITTER_TYPE,source:FLAME_EMITTER_SOURCE,label:'Flame source',fileName:'Flame source',
  transform:flamePoseFromImmersedControls(values.controls),createdAt:new Date().toISOString()};
 const [record]=authorFireObjects([source],values.settings,{});
 // The library receipt includes a URL that cannot travel through edit history.
 // Replay owns the accepted coefficients and immutable basin ID.
 return {record,field:{composition,values:{...values,source:{presetId:effectivePresetId}}}};
}

export function newWaterSource({kind,camera},existing,setup,scene){
 const record=planWaterSource({id:'water:'+crypto.randomUUID(),mode:kind==='water-volume'?'finite_drop':'continuous',
  target:checkedCameraView(camera).target,sources:existing,setup,selectedId:scene.activeObjectId,objects:scene.objects});
 if(setup)return {record};
 const defaults=defaultLocalLiquidSetup();
 return {record,field:{setup:normalizeLocalLiquidSetup({...defaults,waterSampling:resolveAuthoredWaterSampling([...existing,record],defaults)})}};
}

export function checkWaterInsertion(record,existing,setup,mounted){
 const sources=[...existing,record];
 if(record.localLiquidEmitter.mode==='finite_drop'&&mounted)throw Error('Reset water to its initial preview before adding a water volume');
 localLiquidInletPacket(setup,sources);
 resolveAuthoredWaterSampling(sources,setup);
}
