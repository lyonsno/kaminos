// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {execFileSync} from 'node:child_process';
import {projectFireSettingsToSchema,runtimeFireSettings} from '../src/scene-fire-domain.mjs';
const schema=JSON.parse(readFileSync(new URL('../schemas/volume-settings-preset-schema-v2.json',import.meta.url)));
const historicalObserved=JSON.parse(readFileSync(new URL('./fixtures/fire-scene-816e82aa1.json',import.meta.url)));
const observed={...historicalObserved,settings:runtimeFireSettings(historicalObserved.settings,schema).settings};
const before=JSON.parse(readFileSync(new URL('./fixtures/volume-runtime-controls/page-b99.json',import.meta.url)))[0];
const definitions=JSON.parse(execFileSync('python3',[new URL('../tools/scene-worker-control-definitions.py',import.meta.url).pathname,'--page',new URL('../index.html',import.meta.url).pathname],{encoding:'utf8'})).controls;
const path=new URL('../src/scene-worker-fire-settings.mjs',import.meta.url);
const api=await import(path).catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND'&&error.url===path.href)return {};throw error;});
const options={schema,definitions,mappingOptions:{route:before.route}};
test('actual observed saved fire settings map after canonical projection without fabricating persisted coefficients',()=>{
 assert.equal(typeof api.prepareSceneWorkerFireSettings,'function','actual saved fire consumer must join schema and page values');
 const saved=structuredClone(observed.settings),original=structuredClone(saved);
 const result=api.prepareSceneWorkerFireSettings(saved,options);
 assert.equal(result.controls.resolution,Number(saved.domControls['volume-resolution'].value));
 assert.equal(result.controls.volumeScene,'flame');assert.equal(result.controls.emitterAperturePattern,String(saved.domControls['volume-emitter-aperture-pattern'].value));
 assert.equal(result.controls.worldSmokeMaterial,Number(projectFireSettingsToSchema(saved,schema).domControls['volume-world-smoke-material'].value));
 assert.equal(result.controls.immersedFuel,Number(saved.domControls['volume-immersed-fuel'].value));
 assert.equal(result.presentation,'on');assert.deepEqual(saved,original);
 const bad=structuredClone(saved);delete bad.domControls['volume-density'];
 assert.throws(()=>api.prepareSceneWorkerFireSettings(bad,options),/Missing authored fire control volume-density/);
});
test('the worker uses actual page bounds and preserves continuous saved precision and retired requests',()=>{
 assert.equal(typeof api.prepareSceneWorkerFireSettings,'function');
 const saved=projectFireSettingsToSchema(observed.settings,schema);
 saved.domControls['volume-wind-strength'].value=999;
 saved.domControls['volume-immersed-centre-x'].value=7.345678901234;
 saved.domControls['volume-immersed-radius'].value=4.5678901234;
 saved.domControls['volume-immersed-fuel'].value=.7890123456789;
 saved.domControls['volume-emitter-aperture-pattern'].value='spiral';
 const result=api.prepareSceneWorkerFireSettings(saved,options);
 assert.equal(result.controls.windStrength,Number(definitions['volume-wind-strength'].max));
 assert.equal(result.controls.immersedCentreX,7.345678901234);assert.equal(result.controls.immersedRadius,4.5678901234);
 assert.equal(result.controls.immersedFuel,.7890123456789);assert.equal(result.controls.emitterAperturePattern,'spiral');
 assert.ok(result.clamps.some(row=>row.id==='volume-wind-strength'&&row.requested===999));
 const invalid=structuredClone(saved);invalid.domControls['volume-wind-model'].value='missing-model';
 assert.throws(()=>api.prepareSceneWorkerFireSettings(invalid,options),/Unsupported.*volume-wind-model/);
});

// Synthetic canonical receipts exercise this local admission policy. The real
// observed saved coefficient inventory above bears the mapping claim.
function artifact(){
 const values=projectFireSettingsToSchema(observed.settings,schema),route=new URL('http://localhost/');route.searchParams.set(schema.activationParam.key,schema.activationParam.value);
 for(const axis of ['domControls','rendererControls','presentationControls'])for(const descriptor of Object.values(values[axis]))route.searchParams.set(descriptor.param,String(descriptor.rawValue??descriptor.value));
 for(const param of schema.routeExtraParams??[])route.searchParams.set(param,'fixture');
 const hash='a'.repeat(64),preset={identity:'kaminos-volume-settings-preset-v2',kind:'settings-preset',schemaIdentity:schema.identity,
  ...values,controlCount:schema.controlCount,rendererControlCount:schema.rendererControls.length,presentationControlCount:schema.presentationControls.length,route:route.href,
  stateExclusions:Object.fromEntries((schema.excludedStateFields??[]).map(field=>[field,true]))};
 return {identity:'kaminos-volume-settings-preset-artifact-v2',presetId:'vsp-'+hash,contentHash:'sha256:'+hash,schemaIdentity:schema.identity,controlCount:schema.controlCount,preset};
}
const context=()=>{const abort=new AbortController();return {signal:abort.signal,assertCurrent:()=>abort.signal.throwIfAborted(),abort};};
test('pinned basin is validated but cannot replace authoritative saved fire coefficients',async()=>{
 assert.equal(typeof api.createSceneWorkerFireSettingsLoader,'function');const source=artifact(),calls=[],ctx=context();
 const loader=api.createSceneWorkerFireSettingsLoader({...options,fetch:async url=>{calls.push(url);return {ok:true,json:async()=>url.includes('schema')?schema:source};}});
 const saved=projectFireSettingsToSchema(observed.settings,schema);saved.domControls['volume-immersed-fuel'].value=.4567890123;
 const result=await loader.prepare({composition:{flame:{presetId:source.presetId}},fireSettings:saved},ctx);
 assert.equal(result.controls.immersedFuel,.4567890123);assert.equal(result.source.presetId,source.presetId);
 assert.notEqual(result.source.preset.domControls['volume-immersed-fuel'].value,.4567890123);
 await loader.prepare({composition:{flame:{presetId:source.presetId}},fireSettings:saved},ctx);
 assert.equal(calls.filter(url=>url.includes('schema')).length,1,'same runtime reuses its schema');
 assert.equal(calls.filter(url=>url.includes('/api/volume-settings-preset?')).length,1,'initial preparation and actual document restore share the immutable pinned receipt');
 const wrong=api.createSceneWorkerFireSettingsLoader({...options,fetch:async url=>({ok:true,json:async()=>url.includes('schema')?schema:{...source,presetId:'vsp-'+'b'.repeat(64)}})});
 await assert.rejects(wrong.prepare({composition:{flame:{presetId:source.presetId}},fireSettings:saved},ctx),/requested\/effective identity/);
});
test('late saved settings cannot publish after replacement and failed schema acquisition can retry',async()=>{
 assert.equal(typeof api.createSceneWorkerFireSettingsLoader,'function');const ctx=context();let release,attempt=0;
 const wait=new Promise(resolve=>{release=resolve;});
 const stale=api.createSceneWorkerFireSettingsLoader({...options,fetch:async()=>{await wait;return {ok:true,json:async()=>schema};}});
 const pending=stale.prepare({fireSettings:observed.settings},ctx);ctx.abort.abort(Error('replaced'));release();await assert.rejects(pending,/replaced/);
 const retry=api.createSceneWorkerFireSettingsLoader({...options,fetch:async()=>{if(!attempt++)throw Error('offline');return {ok:true,json:async()=>schema};}});
 await assert.rejects(retry.prepare({fireSettings:observed.settings},context()),/offline/);
 assert.ok((await retry.prepare({fireSettings:observed.settings},context())).controls);
 assert.equal(await retry.prepare({composition:null,fireSettings:null},context()),null);
});

test('runtime admission converts retired appearance and explicitly reports unsupported saved fire fallback',async()=>{
 const source=artifact(),ctx=context(),calls=[];
 const loader=api.createSceneWorkerFireSettingsLoader({...options,fetch:async url=>{calls.push(url);return {ok:true,json:async()=>url.includes('schema')?schema:{...source,requestedPresetRef:'@reactant-preview'}};}});
 const retired=structuredClone(observed.settings);retired.domControls['volume-appearance-model'].value='authored';
 const current=await loader.prepare({fireSettings:retired},ctx);assert.equal(current.controls.appearanceModel,'shred-only');
 const unsupported=structuredClone(retired);unsupported.domControls['volume-reaction-law'].value='legacy';
 const fallback=await loader.prepare({fireSettings:unsupported},ctx);
 assert.match(fallback.warning,/SAVED FIRE REPLACED/);assert.match(fallback.warning,/pre-Reactant/);
 assert.equal(fallback.controls.reactionLaw,'reactant-v0');assert(calls.some(url=>url.includes('runtime=1')));
 assert.equal(unsupported.domControls['volume-reaction-law'].value,'legacy');
});

test('worker @reactant-preview preparation enables light-field controls identically to a saved copy and accepts rawValue-only select descriptors (P2-01, P2-04)',async()=>{
 const {prepareFirstFlame}=await import('../src/scene-worker-sources.mjs');
 const {resolveFlameLightingRoute}=await import('../src/scene-authoring.mjs');
 const previewDoc=JSON.parse(execFileSync('python3',['-c',`
import json, sys, tempfile, pathlib
sys.path.insert(0, ${JSON.stringify(new URL('..',import.meta.url).pathname)})
import serve
with tempfile.TemporaryDirectory() as td:
    doc = serve.read_runtime_volume_settings_preset([('local', pathlib.Path(td))], '@reactant-preview')
    print(json.dumps(doc))
`],{encoding:'utf8'}));
 const savedCopy={...structuredClone(previewDoc),label:'Saved preview copy',requestedPresetRef:previewDoc.presetId};
 delete savedCopy.runtimeFallback;

 const makeLoader=responder=>api.createSceneWorkerFireSettingsLoader({
  definitions,
  mappingOptions:next=>{
   const lightFieldParams=new URLSearchParams();
   for(const [k,v] of Object.entries(next?.composition?.route??{}))lightFieldParams.set(k,v);
   return {route:before.route,params:new URLSearchParams(),lightFieldParams:resolveFlameLightingRoute(lightFieldParams)};
  },
  fetch:responder,
 });

 const loader=makeLoader(async url=>{
  if(url.includes('schema'))return {ok:true,json:async()=>schema};
  if(url.includes(encodeURIComponent('@reactant-preview')))return {ok:true,json:async()=>previewDoc};
  return {ok:true,json:async()=>savedCopy};
 });

 const builtIn=await prepareFirstFlame('@reactant-preview',loader,context());
 const stored=await prepareFirstFlame(savedCopy.presetId,loader,context());
 assert.equal(builtIn.field.composition.route.volume_light_field,'1');
 assert.equal(builtIn.field.values.controls.fireLightField,true,'built-in @reactant-preview must prepare controls with the composition lighting route');
 assert.equal(builtIn.field.values.controls.fireLightField,stored.field.values.controls.fireLightField);
 assert.deepEqual(builtIn.field.composition.route,stored.field.composition.route);

 // P2-02: saved artifact impersonating @reactant-preview without runtimeFallback must be rejected.
 const spoofLoader=makeLoader(async url=>({
  ok:true,
  json:async()=>url.includes('schema')?schema:{...savedCopy,requestedPresetRef:'@reactant-preview'},
 }));
 await assert.rejects(prepareFirstFlame('@reactant-preview',spoofLoader,context()),/Reactant preview/);

 // P2-02: same-ID runtimeFallback with empty warning on a saved request must still be rejected.
 const silentFallbackLoader=makeLoader(async url=>({
  ok:true,
  json:async()=>url.includes('schema')?schema:{
   ...savedCopy,
   runtimeFallback:{identity:'kaminos.volume.runtime-basin-fallback.v1',requestedPresetRef:savedCopy.presetId,effectivePresetId:savedCopy.presetId,warning:'',historicalLookPreserved:false},
  },
 }));
 await assert.rejects(prepareFirstFlame(savedCopy.presetId,silentFallbackLoader,context()),/Could not use the selected fire basin/);

 // r2 P2-01 & P2-02: worker prepareFirstFlame rejects missing/null/empty/retyped/conflicting effectivePresetId and retains the preview's 0.5 unit-scale aperture.
 assert.equal(Number(builtIn.field.values.settings.domControls['volume-immersed-radius'].value),Number(stored.field.values.settings.domControls['volume-immersed-radius'].value));
 for(const badEffective of [undefined,null,'',false,'not-a-vsp-id',savedCopy.presetId]){
  const docWithDifferentArtifact={
   ...structuredClone(rawOnlyDocSample()),
   requestedPresetRef:'@reactant-preview',
   runtimeFallback:{
    identity:'kaminos.volume.runtime-basin-fallback.v1',
    requestedPresetRef:'@reactant-preview',
    ...(badEffective===undefined?{}:{effectivePresetId:badEffective}),
    warning:'Built-in cheap Reactant preview (no saved basin selected).',
    historicalLookPreserved:false,
   },
  };
  const badLoader=makeLoader(async url=>({ok:true,json:async()=>url.includes('schema')?schema:docWithDifferentArtifact}));
  await assert.rejects(prepareFirstFlame('@reactant-preview',badLoader,context()),/Reactant preview|runtime fallback/i);
 }
 function rawOnlyDocSample(){
  const other=structuredClone(savedCopy);
  other.preset.domControls['volume-steps'].value=6;
  const u=new URL(other.preset.route);u.searchParams.set('volume_steps','6');other.preset.route=u.toString();
  const h='b'.repeat(64);other.presetId='vsp-'+h;other.contentHash='sha256:'+h;
  return other;
 }

 // P2-04: rawValue-only select descriptors in a valid saved preset must prepare and place cleanly across worker, independent, and standard state projection.
 const rawOnlyDoc=JSON.parse(execFileSync('python3',['-c',`
import copy, json, sys
sys.path.insert(0, ${JSON.stringify(new URL('..',import.meta.url).pathname)})
import serve
schema = json.loads(serve.VOLUME_SETTINGS_PRESET_SCHEMA_PATH.read_text())
src = json.loads((serve.ROOT / 'artifacts/default-basin/reactant-preview-source.json').read_text())
payload, proj = serve.normalize_volume_settings_preset_payload(src['preset'], schema, tolerate_foreign_controls=True)
for k in ('volume-reaction-law', 'volume-emitter-source-law', 'volume-pressure-solver', 'volume-advection-scheme', 'volume-time-step', 'emitter-assay-family'):
    d = payload['domControls'][k]
    rv = str(d.pop('value'))
    d['rawValue'] = rv
h = serve._volume_settings_content_hash(payload, schema)
doc = {
    'identity': serve.VOLUME_SETTINGS_PRESET_ARTIFACT_IDENTITY,
    'schemaIdentity': schema['identity'],
    'presetId': f'vsp-{h}',
    'contentHash': f'sha256:{h}',
    'controlCount': payload['controlCount'],
    'label': 'Raw select kiln',
    'preset': payload,
    'schemaProjection': proj,
}
assert serve._scene_flame_choice(doc) == {'mode': 'saved'}
print(json.dumps(doc))
`],{encoding:'utf8'}));
 const rawLoader=makeLoader(async url=>({ok:true,json:async()=>url.includes('schema')?schema:rawOnlyDoc}));
 const rawPrepared=await prepareFirstFlame(rawOnlyDoc.presetId,rawLoader,context());
 assert.equal(rawPrepared.field.composition.flame.presetId,rawOnlyDoc.presetId);
 assert.equal(rawPrepared.field.values.controls.emitterSourceLaw,'immersed-source');
});
