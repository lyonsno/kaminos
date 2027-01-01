// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createFacetInspection} from '../ash/facet-response.mjs';
import {MeshStandardNodeMaterial,TSL} from '../lib/three.webgpu.js';
import {createInvestigationRecording} from '../src/investigation-recording.mjs';
import {openExperiment} from '../src/workbench-experiments.mjs';
import definition from '../experiments/flumpf-facets.experiment.mjs';
import shoes from '../experiments/flumpf-mesh-shoes.experiment.mjs';
import {surfaceViews} from '../ash/surface-inspection.mjs';

test('an unknown linked mesh setup cannot silently open the straight scrape',async()=>{
  const host={scene:{open(){throw Error('tried to mount the default')}}};
  await assert.rejects(openExperiment(shoes,{host,inputs:{setup:'missing'}}),/Unknown ash setup/);
  await assert.rejects(openExperiment(shoes,{host,inputs:{shot:'missing'}}),/Unknown ash framing/);
});

test('the floor identifies its analytic scene material and separates diagnostic views',()=>{
  assert.match(surfaceViews.material,/analytic/i);
  assert.match(surfaceViews.sliding,/sliding/i);
  assert.match(surfaceViews.rake,/shape/i);
});

test('the live appearance receives the packing source used to draw a new bed', () => {
  const tracked = [];
  const inspection = {mode:'facets', track(material,packed=false) {
    tracked.push({material,packed});
    return material;
  }};
  const surface=createSupportPatchSurface({inspection});
  try {
    const field=createFlumpf({rail:null,poreFraction:.25,floorHistory:true});
    field.add('floor',.01,.01,.025*field.pitch**2);
    surface.update(field);
    assert.ok(tracked.some(({packed,material})=>packed && surface.root.children.some(mesh=>mesh.material===material)),
      'newly drawn packed ash must use the live inspection material');
  } finally {surface.dispose();}
});

test('a failed draw restores the interactive bed and releases its comparison material with the tile', () => {
  const appearance=createFacetInspection();
  const source=appearance.track(new MeshStandardNodeMaterial());
  source.maskNode=TSL.float(1);
  const tile={material:source}, root={children:[tile]};
  let retained, disposed=0;
  assert.throws(()=>appearance.drawIntegral(root,()=>{
    retained=tile.material;
    assert.notEqual(retained,source);
    assert.equal(retained.maskNode,source.maskNode);
    assert.notEqual(retained.outputNode,source.outputNode);
    retained.addEventListener('dispose',()=>disposed++);
    throw Error('interrupted frame');
  }),/interrupted frame/);
  assert.equal(tile.material,source);
  appearance.drawIntegral(root,()=>assert.equal(tile.material,retained));
  source.dispose();
  assert.equal(disposed,1);
});

test('relighting and view changes preserve the other material controls', () => {
  const appearance=createFacetInspection({alignment:.3});
  const before=appearance.read();
  assert.throws(()=>appearance.configure({alignment:0,loose:-1}),/Invalid facet control/);
  assert.deepEqual(appearance.read(),before);
  appearance.configure({azimuth:80});
  appearance.set('normals');
  assert.deepEqual(appearance.read(),{...before,azimuth:80});
});

test('the facet comparison can isolate shared tilt without changing the stroke or its grain size',()=>{
  const appearance=createFacetInspection({width:.00143,alignment:.772});
  const initial=appearance.read();
  assert.ok(initial.coherence>0 && initial.spacing>initial.width,'a stroke should organize multiple grains');
  assert.equal(initial.scrub,1);
  appearance.configure({scrub:0});
  assert.deepEqual(appearance.read(),{...initial,scrub:0});
  appearance.configure({coherence:0,scrub:1});
  assert.deepEqual(appearance.read(),{...initial,coherence:0});
  assert.throws(()=>appearance.configure({coherence:1,spacing:0}),/Invalid facet control/);
  assert.equal(appearance.read().coherence,0);
});

test('an investigation retains the light edit, display, tool contact and reset',async()=>{
  const session={attach:async root=>({id:root.name}),dispose(){},redraw(){},setView(){},onFrame(){}};
  const scene={open:async()=>session,select(){},ground:()=>({height:0}),refreshPresentation(){},
    rendering:()=>({renderer:{domElement:new EventTarget()}})};
  let bench;
  const experiment=await openExperiment(definition,{host:{scene},inputs:{view:'facets'},onInputsChange:value=>{bench=value;}});
  const recording=createInvestigationRecording({id:'ash',source:{kind:'fixture'},initial:{},startingConditions:{kind:'bed'}});
  try{
    assert.equal((await experiment.read()).ashResponse.neural,false);
    assert.equal((await experiment.read()).ashResponse.kind,'analytic');
    await experiment.invoke('setView','normals');
    assert.equal((await experiment.read()).ashResponse.kind,'diagnostic');
    await experiment.invoke('setParameters',{azimuth:50,coherence:.85,spacing:.021,scrub:.6});
    await experiment.invoke('setView','integral');
    assert.equal(bench?.view,'integral');
    assert.equal(bench.parameters.azimuth,50);
    await experiment.invoke('moveTool',{id:'disk',position:[-.12,.025,-.08]});
    await experiment.invoke('resetBed');
    const result=recording.snapshot();
    assert.equal(result.complete,true,JSON.stringify(result.issues));
    assert.deepEqual(result.operations.map(row=>row.target),['Ash bed','Ash bed','Ash bed','Round press','Ash bed']);
    const [,light,view,contact,reset]=result.operations;
    assert.equal(light.effective.azimuth,50);
    assert.equal(light.effective.coherence,.85);
    assert.equal(light.effective.scrub,.6);
    assert.equal(view.effective,'integral');
    assert.ok(contact.effective.compacted>0);
    assert.equal(reset.effective.lastContact,null);
    assert.equal(reset.effective.parameters.azimuth,50);
    assert.equal(reset.effective.parameters.spacing,.021);
    assert.equal(reset.effective.parameters.scrub,.6);
  }finally{recording.finish();await experiment.dispose();}
});

test('a crossed track keeps exposed work under scene lights without making the work byte a bump height',()=>{
  const field=createFlumpf({rail:null,poreFraction:.25,floorHistory:true});
  const x=.01,z=.01;
  field.add('floor',x,z,.04*field.pitch**2);
  const h=field.height('floor',x,z);
  field.floorHistory.recordMoment(x,z,h,0,0,1);
  const surface=createSupportPatchSurface({packingRelief:false,workedFloor:true});
  try {
    surface.update(field);
    const tile=surface.root.children.find(m=>m.material.map);
    assert.ok(tile,'a worked tile survives complete directional cancellation');
    const m=tile.material;
    const [r,g,b,a]=m.map.image.data;
    assert.ok(r<255);
    assert.deepEqual([g,b,a],[128,128,255]);
    assert.equal(m.bumpMap,null);
    assert.ok(m.normalNode && m.maskNode && m.roughnessNode);
    const inputs=new Set();
    m.roughnessNode.traverse(node=>{if(node.isTextureNode)inputs.add(node.value);});
    assert.ok(inputs.has(m.map),'unresolved roughness must still receive the work map');
    assert.equal(m.outputNode,null);
    surface.setView('sliding');
    assert.ok(m.outputNode);
    surface.setView('material');
    assert.equal(m.outputNode,null);
    field.add('floor',x,z,.013*field.pitch**2);
    surface.update(field);
    assert.ok(surface.root.children.every(m=>!m.material.map));
  } finally {surface.dispose();}
});

test('switching from the integral to scene lights hands lighting back to the renderer',()=>{
  const inspection=createFacetInspection();
  const m=inspection.track(new MeshStandardNodeMaterial(),true,TSL.vec2(0),TSL.float(1));
  try{
    inspection.set('integral');
    const mean=m.outputNode;
    inspection.set('scene');
    assert.equal(m.outputNode,null);
    assert.ok(m.normalNode);
    inspection.set('integral');
    assert.equal(m.outputNode,mean);
    assert.equal(m.normalNode,null);
  }finally{m.dispose();}
});
test('a lighting preparation failure still releases every warm key and retires the inspection',async()=>{
  const {inspectShoes}=await import('../experiments/flumpf-shoe-fixture.mjs');
  const released=[];
  let count=0;
  const inspection=inspectShoes({placeSpotLight(){
    const id=++count;
    let active=true;
    return {id,active:()=>active,remove(){active=false;},async dispose(){
      released.push(id);
      if(id===1)throw Error('lighting preparation failed');
    }};
  }},{},0);
  inspection.setKey(true);
  inspection.setKey(false);
  inspection.setKey(true);
  await assert.rejects(inspection.dispose(),/lighting preparation failed/);
  assert.deepEqual(released,[1,2]);
  assert.equal(inspection.keyId(),null);
});
