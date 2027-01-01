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
import support from '../experiments/flumpf-support-patches.experiment.mjs';
import shoes from '../experiments/flumpf-mesh-shoes.experiment.mjs';
import * as floorWork from '../ash/floor-work.mjs';
import {put} from '../ash/mobile-work.mjs';
import {RGFormat,Group,Mesh,BoxGeometry} from '../lib/three.core.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {createFloorHistoryMaterials} from '../ash/floor-history-material.mjs';
import {surfaceViews,createSurfaceInspection} from '../ash/surface-inspection.mjs';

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

test('a finish averages conditioning through the visible depth after summing overlapping doses',()=>{
  const h=.056,d=floorWork.skinDepth;
  const layer=(at,depth,dose,under)=>put(under,at,depth,dose*depth/d,0,0);
  const amount=x=>-Math.expm1(-x/12);
  const check=(stack,top,expected)=>assert.ok(Math.abs(floorWork.exposedFinish(stack,top)-expected)<1e-10);
  const whole=layer(h,d,8);
  check(whole,h,amount(8));
  check(whole,h+d/2,amount(8)/2);
  check(whole,h+d,0);
  check(layer(h,d/2,8,layer(h-d/2,d/2,8)),h,amount(8));
  check(layer(h,d/2,4,whole),h,(amount(12)+amount(8))/2);
  check(layer(h,d,8,layer(h,d/2,4)),h,(amount(12)+amount(8))/2);
  check(layer(h,d*2,8),h,amount(8));
  check(layer(h,d/4,32),h,amount(32)/4);
  check(undefined,h,0);
});

test('a grazing tooth conditions real ash after fast saturation, and cover hides the finish',()=>{
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const x=.53,z=.01,h=.056,area=f.pitch**2;
  f.add('floor',x,z,h*area);
  const root=new Group().add(new Mesh(new BoxGeometry(.035,.056,.1).translate(0,.028,0)));
  const map=bakeUnderside(root),a=[x,h,-.15],b=[x,h,.15];
  const inspection=createSurfaceInspection(true);
  const floor=createFloorHistoryMaterials({color:0xffffff,roughness:.95},undefined,true,inspection);
  function sample(){
    floor.update(f,new Map(),false);
    const m=floor.get('0,0');
    if(!m.map)return [0,0];
    let image;
    m.colorNode.traverse(node=>{if(node.isTextureNode && node.value?.format===RGFormat)image=node.value.image;});
    assert.ok(image,'missing shared print and finish texture');
    const k=Math.floor(x/f.tileSize*image.width)+image.width*Math.floor(z/f.tileSize*image.width);
    return [255-m.map.image.data[k*4],image.data[k*2+1]];
  }
  try{
    for(const [i,[from,to]] of [[a,b],[b,a],[a,b],[b,a]].entries()){
      const contact=f.sweep(from,to,map.radius,shoeSweep(map,from,to,0));
      assert.ok(contact.compacted<1e-12 && contact.removed<1e-12);
      const [fast,finish]=sample();
      assert.ok(fast>= (i ? 255 : 250));
      assert.equal(finish,Math.round(255*-Math.expm1(-(i+1)/3)));
    }
    const untouched=sample();
    inspection.set('finish');
    assert.ok(floor.get('0,0').outputNode);
    inspection.set('material');
    assert.equal(floor.get('0,0').outputNode,null);
    assert.deepEqual(sample(),untouched);
    f.add('floor',x,z,.006*area);
    assert.equal(sample()[1],Math.round(255*-Math.expm1(-4/3)/2));
    f.add('floor',x,z,.006*area);
    assert.deepEqual(sample(),[0,0]);
  }finally{floor.clear();}
});

test('the same rubbed floor can show the original response without writing new history',async()=>{
  const s=createSupportPatchSurface({workedFloor:true});
  try{
    assert.equal(s.read().finishEnabled,true);
    s.setFinish(false);
    assert.equal(s.read().finishEnabled,false);
    assert.throws(()=>s.setFinish('false'),/finish/i);
    const a=createFacetInspection();
    assert.equal(a.read().finish,1);
    a.configure({finish:0});
    assert.equal(a.read().finish,0);
  }finally{s.dispose();}
  await assert.rejects(openExperiment(shoes,{host:{},inputs:{finish:1}}),/finish/i);
  const host={scene:{open(){throw Error('opened a session before validating inputs');}}};
  await assert.rejects(openExperiment(support,{host,inputs:{fixture:'shoes',finish:1}}),/finish/i);
  await assert.rejects(openExperiment(support,{host,inputs:{fixture:'shoes',finish:true,workedFloor:false}}),/finish/i);
});

test('tumbling moves all the work but releases the consolidated surface on a lip',()=>{
  const d=floorWork.skinDepth,h=.056;
  const rub=put(undefined,h,d,12,0,0);
  const original=floorWork.exposedFinish(rub,h);
  // Both a folded slide and a packet can arrive with exactly this history.
  const dose=Float64Array.of(d,12,0,0);
  for(const slide of [false,true]){
    const surface=floorWork.settleWork(undefined,h,d,dose,slide,slide?undefined:dose);
    assert.equal(surface.stock[0].work,12);
    const land=surface.samples[0][0].finish;
    assert.equal(land.work,12);
    assert.ok(Math.abs(floorWork.exposedFinish(land,h)-original*.25)<1e-10);
    const rubbedAgain=put(land,h,d,12,0,0);
    assert.equal(rubbedAgain.work,24);
    assert.ok(Math.abs(floorWork.exposedFinish(rubbedAgain,h)-(.25*-Math.expm1(-2)+.75*original))<1e-10);
    const exposed=floorWork.erodeWork({uniform:[{mask:65535,layers:[],finish:rubbedAgain}],plane:h},h-d/2).uniform[0].finish;
    assert.ok(Math.abs(exposed.work-12)<1e-10);
    assert.ok(Math.abs(floorWork.exposedFinish(exposed,h-d/2)-floorWork.exposedFinish(rubbedAgain,h)/2)<1e-10);
  }
});

test('the projected reference and fitted response can share a bed then return to the grain comparison',()=>{
  const a=createFacetInspection();
  const source=a.track(new MeshStandardNodeMaterial());
  const tile={material:source}, root={children:[tile]};
  const right=()=>a.drawIntegral(root,()=>tile.material.outputNode);
  try{
    const oldLeft=source.outputNode, oldRight=right();
    a.set('fit');
    assert.ok(source.outputNode && right());
    assert.notEqual(source.outputNode,oldLeft);
    assert.notEqual(right(),oldRight);
    assert.notEqual(right(),source.outputNode);
    a.set('fitError');
    assert.ok(source.outputNode);
    a.set('compare');
    assert.equal(source.outputNode,oldLeft);
    assert.equal(right(),oldRight);
  }finally{source.dispose();}
});

test('a packet corner can hold inventory without concentrating the visible finish',()=>{
  const d=floorWork.skinDepth,h=.056;
  const landing=Float64Array.of(d,12,0,0, d,12,0,0);
  const inventory=Float64Array.of(2*d,24,0,0, 0,0,0,0);
  const bed=floorWork.settleWork(undefined,h,d,landing,false,inventory);
  assert.equal(bed.stock[0].work,24);
  assert.equal(bed.stock[1],undefined);
  for(const [part] of bed.samples){
    assert.ok(Math.abs(floorWork.exposedFinish(part.finish,h)+.25*Math.expm1(-1))<1e-10);
  }
});

test('the rubbed fraction of a contour keeps full local finish, the outside stays clean',()=>{
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const x=.53,z=.01,h=.056;
  f.add('floor',x,z,h*f.pitch**2);
  const map=bakeUnderside(new Group().add(new Mesh(new BoxGeometry(.0125,.056,.1).translate(0,.028,0))));
  const a=[x,h,-.15],b=[x,h,.15];
  for(const [from,to] of [[a,b],[b,a],[a,b]]){
    f.sweep(from,to,map.radius,shoeSweep(map,from,to,0));
  }
  const {surface,cover}=f.floorHistory.sample(x,z);
  const edge=surface.samples.find(parts=>parts.length===2);
  assert.ok(edge,'need a partially covered texel');
  for(const part of edge){
    const touch=floorWork.exposed(part.layers,cover).work>0;
    assert.ok(Math.abs(floorWork.exposedFinish(part.finish,cover)-(touch ? -Math.expm1(-1) : 0))<1e-7);
  }
});

for(const edge of [.52875,.5276])test('cut beside rubbed ash retains the old finish outside the sole at '+edge,()=>{
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const x=.53,z=.01,h=.056;
  f.add('floor',x,z,h*f.pitch**2);
  function sweep(width,mid,y){
    const map=bakeUnderside(new Group().add(new Mesh(new BoxGeometry(width,.056,.1).translate(0,.028,0))));
    const a=[mid,y,-.15],b=[mid,y,.15];
    return f.sweep(a,b,map.radius,shoeSweep(map,a,b,0));
  }
  for(let i=0;i<4;i++)sweep(.035,x,h);
  const sample=()=>f.floorHistory.sample(x,z);
  const prior=sample();
  const before=prior.surface.samples.map(([part])=>floorWork.exposedFinish(part.finish,prior.cover));
  const cut=sweep(.02,edge-.01,h-.025);
  assert.ok(cut.removed>0);
  const {surface,cover}=sample();
  const expected=edge===.52875?0xcccc:0xffff;
  for(let i=3;i<64;i+=8){
    const untouched=surface.samples[i].find(part=>part.mask===expected);
    assert.ok(untouched,'measured piece outside the tool');
    assert.ok(floorWork.exposed(untouched.layers,cover).work>.99);
    assert.ok(before[i]>.7);
    assert.ok(Math.abs(floorWork.exposedFinish(untouched.finish,cover)-before[i])<1e-10);
    assert.ok(floorWork.exposedFinish(surface.samples[i-1][0].finish,cover)<.4);
  }
});
