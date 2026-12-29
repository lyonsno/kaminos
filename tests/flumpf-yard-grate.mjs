// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Box3,BufferGeometry,Float32BufferAttribute,Mesh,MeshBasicMaterial} from '../lib/three.core.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {receivingSurface} from '../experiments/flumpf-kiln-fixture.mjs';
import yard from '../experiments/flumpf-firing-yard.experiment.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import * as support from '../experiments/flumpf-grate-support.mjs';

function plate(x,z,w,d,y) {
  return [x,y,z, x,y,z+d, x+w,y,z+d, x+w,y,z+d, x+w,y,z, x,y,z];
}
function metal(points) {
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(points,3));
  const root=new Group();
  root.add(new Mesh(geometry,new MeshBasicMaterial()));
  root.updateMatrixWorld(true);
  return root;
}

const banks=[...plate(0,0,.105,.076,.25),...plate(0,.083,.105,.092,.25),...plate(0,0,.105,.175,.1)];
function rain(points=banks,shift=0){
  const root=metal(points),bounds=new Box3().setFromObject(root);
  bounds.min.x-=shift;bounds.min.z-=shift;
  const rec=receivingSurface(root,'casting',bounds,.035,new Map());
  // Without a mesh receiver this runs the original yard's measured chart.
  rec.createSurface=support.yardGrateSurface;
  return createFlumpf({rail:null,depth:4,poreFraction:.25,receivers:[rec]});
}
function drain(f) {
  // A packet walking between these two small banks should settle in seconds.
  for(let i=0;i<300 && f.active();i++)f.advance(1/30);
  assert.equal(f.active(),false,'runoff trapped on the receiver');
}
test('yard rain reaches the metal in a 7 mm opening and under a bar at either chart origin',()=>{
  for(const shift of [0,.0175]){
    const f=rain(banks,shift);
    for(const z of [.073,.079,.085])assert.ok(Math.abs(f.column(.05,z).y-(z===.079?.1:.25))<1e-7,'wrong bare landing at '+z);
    assert.ok(Math.abs(f.column(.05,.073,.18).y-.1)<1e-7,'missed underpass');
    for(const [z,y] of [[.079,.3],[.073,.17]])f.emit({x:.05,y,z,volume:1.5e-6});
    drain(f);
    assert.ok(f.column(.05,.079).y>.1+1e-6);
    assert.equal(f.column(.05,.073).y,.25);
    assert.equal(f.column(.05,.085).y,.25);
  }
});

test('the same deposited faces draw and catch the next packet, with local redraw and no stock across air',()=>{
  const f=rain([...banks,...plate(.6,0,.105,.076,.25)]);
  const support=f.footprints[0],draw=createSupportPatchSurface({batchFloor:true});
  try{
    for(const x of [.05,.65]) f.emit({x,y:.29,z:.032,volume:1.5e-6,closed:3e-7});
    drain(f);
    draw.update(f);
    const visited=new Set(),drawBlock=support.coatingTriangles;
    assert.equal(typeof drawBlock,'function','live mesh coating must support block reconstruction');
    support.coatingTriangles=k=>{visited.add(k);return drawBlock(k);};
    f.emit({x:.05,y:.29,z:.032,volume:1.5e-6,closed:3e-7});
    drain(f);draw.update(f);
    assert.equal(visited.size,1);
    const mesh=draw.root.children.find(m=>m.userData.ashReceiver==='casting');
    assert.ok(mesh.geometry.userData.coatingSpans.size>=2);
    const {index,attributes:{position:p},drawRange}=mesh.geometry;
    let volume=0;
    for(let k=0;k<drawRange.count;k+=3) {
      const [a,b,c]=[0,1,2].map(i=>index.getX(k+i));
      const x=(p.getX(a)+p.getX(b)+p.getX(c))/3,z=(p.getZ(a)+p.getZ(b)+p.getZ(c))/3;
      const y=(p.getY(a)+p.getY(b)+p.getY(c))/3;
      assert.ok(Math.abs(f.column(x,z).y-y)<1e-6);
      const area=((p.getZ(b)-p.getZ(a))*(p.getX(c)-p.getX(a))-(p.getX(b)-p.getX(a))*(p.getZ(c)-p.getZ(a)))/2;
      volume+=area*(y-.25);
    }
    assert.ok(Math.abs(volume-4.5e-6)<1e-10,'the visible deposit must contain the settled volume');
    assert.ok(Math.abs(support.occupied().reduce((n,c)=>n+c.closed,0)-9e-7)<1e-14);
    assert.equal(f.column(.05,.085).y,.25);
    assert.equal(draw.update(f),0);
  } finally {draw.dispose();}
});

test('a full upper bank sheds into the real gap and keeps material and packing through the fall',()=>{
  const f=rain();
  for(let i=0;i<4;i++)f.emit({x:.044,y:.35,z:.073,volume:.00008,closed:.00001});
  drain(f);
  const held=f.footprints[0].occupied();
  assert.ok(f.settlement().footprintShedVolume>0 && held.some(c=>c.y<.2),'lower bank did not receive spill');
  const floor=f.patches('floor');
  assert.ok(Math.abs([...held,...floor].reduce((n,c)=>n+c.volume,0)-.00032)<1e-12);
  assert.ok(Math.abs([...held,...floor].reduce((n,c)=>n+c.closed,0)-.00004)<1e-12);
  assert.equal(f.column(.05,.085).y,.25);
});

test('the yard can restart the same shower with the grate switched in either direction',async t=>{
  t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>({scene:metal(banks)}));
  const log=[];
  let tick,view;
  const session={attach(){return {id:'yard'};},setView(p){view=p;},readView:()=>view,onFrame(f){tick=f;},redraw(){},dispose(){}};
  const host={scene:{open:()=>session,ground:()=>({height:0})}};
  const make=inputs=>yard.create({host,inputs,record:e=>log.push(e)});
  const app=await make({});
  try{
    const o=app.operations;
    assert.equal(app.read().meshGrate,false);
    o.setPacketCm3(2);o.setIntensity(2);
    tick({deltaSeconds:.1});
    const before=app.read();
    o.setFallout(false);
    assert.throws(()=>o.setMeshGrate('true'),/boolean/);
    assert.equal(o.setMeshGrate(false).volume,before.volume);
    const enabled=o.setMeshGrate(true);
    assert.equal(enabled.meshGrate,true);
    assert.equal(enabled.airborne,0);
    assert.equal(enabled.fallout,false);
    assert.deepEqual(enabled.view,before.view);
    assert.equal(enabled.packetCm3,2);
    assert.equal(enabled.intensity,2);
    assert.equal(log.at(-1).effective,true);
    o.setFallout(true);tick({deltaSeconds:.1});
    assert.equal(app.read().volume,before.volume);
    assert.equal(o.reset().meshGrate,true);
    assert.equal(o.setMeshGrate(false).meshGrate,false);
  }finally{await app.dispose();}
  const on=await make({meshGrate:true});
  try{assert.equal(on.read().meshGrate,true);}finally{await on.dispose();}
  await assert.rejects(make({meshGrate:'false'}),/boolean/);
});

test('a trailing grain caught inside newly deposited ash cannot fall through its bar',()=>{
  const f=rain(),x=.035,z=.05;
  f.emit({x,z,y:.251,volume:1.5e-6});
  f.depositColumn(x,z,.000012);
  assert.ok(f.column(x,z).y>.251,'the coat must grow past the moving grain');
  drain(f);
  assert.equal(f.patchCount('floor'),0);
  assert.ok(Math.abs(f.footprints[0].occupied().filter(c=>c.y>.2).reduce((n,c)=>n+c.volume,0)-.0000135)<1e-12);
});

test('runoff on a folded triangle meets the intervening shelf before it can reach the hidden rim',()=>{
  const ramp=[0,.12,0, 0,.02,.1, .1,.02,.1];
  const f=rain([...ramp,...plate(-.04,.07,.2,.14,.04)]);
  f.emit({x:.033,y:.2,z:.066,volume:1.5e-6,closed:2e-7});
  for(let i=0;i<100&&f.active();i++){
    f.advance(1/30);
    for(const p of f.parcels)if(p.x>-.04 && p.x<.16 && p.z>.07 && p.z<.21)
      assert.ok(p.y>=.04-1e-7,'runoff went through the shelf at '+p.y);
  }
  assert.equal(f.active(),false);
  const shelf=f.footprints[0].occupied().filter(c=>Math.abs(c.y-.04)<1e-7);
  assert.ok(Math.abs(shelf.reduce((v,c)=>v+c.volume,0)-1.5e-6)<1e-12);
  assert.ok(Math.abs(shelf.reduce((v,c)=>v+c.closed,0)-2e-7)<1e-12);
});

test('an unrelated high plate over a glide stays dry when the packet came in below it',()=>{
  const ramp=[0,.12,0, 0,.02,.1, .1,.02,.1];
  const f=rain([...ramp,...plate(-.04,.07,.2,.14,.04),...plate(-.04,0,.2,.2,.25)]);
  f.emit({x:.033,y:.16,z:.066,volume:1.5e-6});
  drain(f);
  const held=f.footprints[0].occupied();
  assert.ok(held.every(c=>c.y<.2));
  assert.ok(held.some(c=>Math.abs(c.y-.04)<1e-7));
});

test('runoff through a narrow slot cannot fill straight through the opposite bank',()=>{
  const f=rain([...banks.slice(0,-18),...plate(0,0,.105,.175,.249)]);
  for(let n=0;n<2;n++){
    f.emit({x:.05,y:.35,z:.079,volume:1.5e-6});
    drain(f);
    assert.equal(f.column(.05,.085).y,.25);
  }
  const s=f.footprints[0];
  // Inspect before any runoff recontacts the banks from above.
  assert.ok(s.count>0 && s.occupied().every(c=>c.y<.25));
  for(const [block] of s.takeDirtyBlocks(true)){
    const {positions,indices}=s.coatingTriangles(block);
    for(const i of indices)if(positions[3*i+2]>Math.fround(.083)+1e-9 || positions[3*i+2]<Math.fround(.076)-1e-9)
      assert.ok(positions[3*i+1]<=.25+1e-9);
  }
  for(let n=0;n<2;n++){
    f.emit({x:.05,y:.35,z:.079,volume:1.5e-6});
    drain(f);
    assert.equal(f.column(.05,.085).y,.25);
  }
  assert.ok(Math.abs(f.volume()-6e-6)<1e-14);
});

test('an underflowing share cannot poison volume or lose closed space',()=>{
  const f=rain();
  f.emit({x:.035,y:.3,z:.049,volume:4*Number.MIN_VALUE,closed:Number.MIN_VALUE});
  drain(f);
  assert.equal(f.volume(),5*Number.MIN_VALUE);
  const held=f.footprints[0].occupied();
  assert.equal(held.reduce((n,c)=>n+c.volume,0),4*Number.MIN_VALUE);
  assert.equal(held.reduce((n,c)=>n+c.closed,0),Number.MIN_VALUE);
});

test('a single level triangle spills over its open edge after the centre fills',()=>{
  const f=rain([0,.08,0, 0,.08,.03, .03,.08,.03]);
  for(let i=0;i<12;i++)f.emit({x:.01,y:.14,z:.02,volume:1.5e-6,closed:3e-7});
  drain(f);
  const stock=f.footprints[0].occupied();
  assert.ok(stock.length>0 && f.patchCount('floor')>0);
  assert.ok(stock.every(c=>c.thickness<.03));
  assert.ok(Math.abs(f.volume()-12*1.8e-6)<1e-14);
});
