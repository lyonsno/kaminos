// kaminos-test: node
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import * as THREE from '../lib/three.core.js';
import {createViewProjection} from '../src/view-projection.mjs';
import {createFiniteFluidHost} from '../src/finite-fluid-host.mjs';
import {createFireProxySync} from '../src/fire-proxy-sync.mjs';
import {createProxySnapshotRegistry} from '../src/proxy-snapshot.mjs';

const source=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const start=source.indexOf('  function syncAuthoredWaterFlameTransport()');
const end=source.indexOf('  window.kaminosWaterFlameRenderingState=',start);
assert.ok(start>0&&end>start);
for(const unregister of ['depth','water','request','hidden-water','hidden-fire','orthographic']) {
  const canvas={style:{visibility:''}},registry=createProxySnapshotRegistry();
  let consumer=null;
  const prototype={isActive:()=>true,canvasElement:()=>canvas,setSceneTransportConsumer(fn){consumer=fn;},
    getResidualFieldGeneration:()=>1,setResidualPartialsConsumer:()=>true,
    setCanvasPresentationSuppressed:value=>value,setProxyPacing:value=>value};
  const proxy=createFireProxySync({registry,readDomain:()=>({translation:[0,0,0],scale:1}),
    createLayer:()=>({setSnapshot(){},dispose(){},clear(){},state:()=>({}),group:{visible:true}})});
  registry.publish('fire',{fieldGeneration:1,count:0});
  const camera=new THREE.PerspectiveCamera(40,1,.01,100);camera.position.z=5;
  const context={camera,volumePrototype:prototype,localLiquidHost:{presentation:'full',supportsVolumeTransport:true},viewportDisplay:{fire:'full'},
    hidden:new Set(),isSceneItemVisible:id=>!context.hidden.has(id),syncWaterProxy(){},
    ordinaryDepthEnabled:true,requested:null,transportPrototype:null,transportCanvasVisibility:'',
    authoredWaterFlameTransportActive:false,consumeSceneTransportFrame(){},fireProxySync:proxy};
  context.fireLightFieldRouteParams=()=>new URLSearchParams(context.requested===null?{}:{volume_light_field_water_transport:context.requested?'1':'0'});
  context.syncFireProxy=()=>proxy.sync({prototype,visible:context.isSceneItemVisible('flame-field'),display:context.viewportDisplay.fire==='proxy',required:false,
    camera:{layers:{enable(){},disable(){}}},layerId:4,canvas});
  context.waterFeature={get host(){return context.localLiquidHost;},get paused(){return context.localLiquidPaused;}};
 runInNewContext(source.slice(start,end),context);
  const binding=source.match(/viewProjection=createViewProjection\(\{camera,target:\(\)=>controls.target[^;]+;/)[0];
  Object.assign(context,{createViewProjection,controls:{target:new THREE.Vector3()}});runInNewContext(binding,context);
  const frame=()=>{context.syncAuthoredWaterFlameTransport();context.syncFireProxy();};
  frame();assert.ok(consumer,'ordinary authored water/fire must compose without a URL flag');assert.equal(canvas.style.visibility,'hidden');
  context.viewportDisplay.fire='proxy';frame();assert.equal(consumer,null);assert.equal(proxy.effective(),true);
  context.viewportDisplay.fire='full';frame();
  assert.ok(consumer);assert.equal(proxy.effective(),false);
  assert.equal(canvas.style.visibility,'hidden','proxy release must preserve active transport hiding in the same frame');
  frame();
  if(unregister==='orthographic'){context.viewProjection.setOrthographic(true);assert.equal(consumer,null,'projection transition releases transport synchronously, before the next volume frame');}
  if(unregister==='depth')context.ordinaryDepthEnabled=false;
  if(unregister==='water')context.localLiquidHost.presentation='proxy';
  if(unregister==='request')context.requested=false;
  if(unregister==='hidden-water')context.hidden.add('water-field');
  if(unregister==='hidden-fire'){
    context.hidden.add('flame-field');
    context.syncFireProxy(); // A separate scene draw can reconcile visibility first.
  }
  frame();
  assert.equal(consumer,null);assert.equal(proxy.effective(),false);
  assert.equal(canvas.style.visibility,unregister==='hidden-fire'?'hidden':'','ordinary native flame must obey current visibility after transport unregistration');
  if(unregister==='orthographic'){context.viewProjection.setOrthographic(false);assert.ok(consumer);assert.equal(canvas.style.visibility,'hidden');}
  if(unregister==='hidden-fire'){
    context.hidden.clear();frame();assert.ok(consumer);assert.equal(canvas.style.visibility,'hidden');
    context.ordinaryDepthEnabled=false;frame();assert.equal(canvas.style.visibility,'');
  }
}
console.log('native transport / fire proxy presentation ownership passed');

// The actual finite facade does not encode volume segments. Never transfer
// presentation ownership merely because its Full/Proxy UI matches continuous.
const finite=await createFiniteFluidHost({setup:{dt:1/240,playbackMode:'render_cadence',support:{kind:'invisible_box'},solver:{particleCount:8,diagnosticPopulation:{},diagnosticBox:{},rendererMode:'screen_space_refraction'}},device:{},
 createSolver:async()=>({available:true,step(){},getDebugState:()=>({}),destroy(){}}),
 createPresentation:()=>({render(){},state:()=>({}),dispose(){}})});
for(const replacing of [false,true]){
 const canvas={style:{visibility:''}};let consumer=null;
 const prototype={isActive:()=>true,canvasElement:()=>canvas,setSceneTransportConsumer:fn=>consumer=fn};
 const scope={camera:new THREE.PerspectiveCamera(),volumePrototype:prototype,localLiquidHost:replacing?{presentation:'full',supportsVolumeTransport:true}:finite,viewportDisplay:{fire:'full'},
  ordinaryDepthEnabled:true,transportPrototype:null,transportCanvasVisibility:'',authoredWaterFlameTransportActive:false,
  fireLightFieldRouteParams:()=>new URLSearchParams({volume_light_field_water_transport:'1'}),isSceneItemVisible:()=>true,syncWaterProxy(){},syncFireProxy(){},consumeSceneTransportFrame(){},fireProxySync:null};
 scope.waterFeature={get host(){return scope.localLiquidHost;}};
 runInNewContext(source.slice(start,end),scope);
 if(replacing){scope.syncAuthoredWaterFlameTransport();assert.ok(consumer);assert.equal(canvas.style.visibility,'hidden');scope.localLiquidHost=finite;}
 scope.syncAuthoredWaterFlameTransport();
 assert.equal(consumer,null,'unsupported finite presenter retains ordinary flame ownership');
 assert.equal(scope.authoredWaterFlameTransportActive,false);
 assert.equal(canvas.style.visibility,'','initial/replacement finite host must not hide the only flame');
}
finite.dispose();
