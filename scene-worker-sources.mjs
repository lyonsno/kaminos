import {COMPOSITION_SCHEMA,normalizeComposition} from './scene-authoring.mjs';
import {authorFireObjects} from './scene-fire-domain.mjs';
import {FLAME_EMITTER_ID,FLAME_EMITTER_SOURCE,FLAME_EMITTER_TYPE,flamePoseFromImmersedControls} from './scene-flame-emitter.mjs';
import {checkedCameraView} from './scene-camera-views.mjs';
import {defaultLocalLiquidSetup,localLiquidInletPacket,LOCAL_LIQUID_EMITTER_SCHEMA,normalizeLocalLiquidSetup} from './local-liquid-setup.mjs';
import {createLocalLiquidEmitterSceneRecord} from './local-liquid-scene-object.mjs';
import {resolveAuthoredWaterSampling} from './authored-water-drop.mjs';

export async function prepareFirstFlame(presetId,loader,ctx){
 if(!presetId)throw Error('Choose a saved immersed-source basin for the first flame');
 const composition=normalizeComposition({schema:COMPOSITION_SCHEMA,flame:{presetId,stationary:true,label:presetId},lightGainStops:0,
  route:{volume_light_field:'1',volume_light_field_scene_depth:'1',volume_light_field_test_scene:'0',volume_light_field_shadows:'1',volume_collision:'off'}});
 const values=await loader.prepare({composition},ctx);
 if(values.warning||values.source?.presetId!==presetId)throw Error('Could not use the selected fire basin. '+(values.warning??'Basin identity changed'));
 const controls=values.settings.domControls;
 if(controls['volume-emitter-source-law']?.value!=='immersed-source')throw Error('Choose an immersed-source basin for a placeable scene emitter');
 if(controls['volume-pressure-solver']?.value!=='converged-open-top'||controls['volume-advection-scheme']?.value!=='maccormack'||controls['volume-time-step']?.value!=='uniform')
  throw Error('Choose a converged open-top MacCormack basin with uniform time stepping');
 composition.flame.label=values.source.label||presetId;
 const source={id:FLAME_EMITTER_ID,type:FLAME_EMITTER_TYPE,source:FLAME_EMITTER_SOURCE,label:'Flame source',fileName:'Flame source',
  transform:flamePoseFromImmersedControls(values.controls),createdAt:new Date().toISOString()};
 const [record]=authorFireObjects([source],values.settings,{});
 // The library receipt includes a URL that cannot travel through edit history.
 // Replay owns the accepted coefficients and immutable basin ID.
 return {record,field:{composition,values:{...values,source:{presetId}}}};
}

export function newWaterSource({kind,camera},existing,setup){
 const finite=kind==='water-volume',target=checkedCameraView(camera).target;
 const transform={position:[target[0],target[1]+1,target[2]],rotation:[finite?0:Math.PI/2,0,0],scale:[1,1,1]};
 const record=createLocalLiquidEmitterSceneRecord({id:'water:'+crypto.randomUUID(),transform,
  ...(finite?{label:'Water volume',settings:{schema:LOCAL_LIQUID_EMITTER_SCHEMA,mode:'finite_drop',drop:{width:.5,samplesPerUnit:48}}}:{})});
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
