// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Box3,BoxGeometry,CylinderGeometry,DoubleSide,BufferGeometry,Float32BufferAttribute,Mesh,MeshBasicMaterial} from '../lib/three.core.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {receivingSurface} from '../experiments/flumpf-kiln-fixture.mjs';
import {makeYardShoe,moveShoe} from '../experiments/flumpf-shoe-fixture.mjs';
import yard from '../experiments/flumpf-firing-yard.experiment.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {imprintSide} from '../ash/coating-contact.mjs';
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
    assert.equal(enabled.grateCm3,0);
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

test('landing on one bar leaves a coated bar 11 cm away out of the rebuild',()=>{
  const f=rain([...plate(0,0,.026,.05,.1),...plate(.11,0,.026,.05,.1)]);
  const s=f.footprints[0];
  function drop(x){f.emit({x,y:.18,z:.024,volume:.3e-6});}
  drop(.012);drop(.122);
  drain(f);
  const rebuilt=()=>s.takeDirtyBlocks(false).flatMap(([k])=>
    s.coatingTriangles(k).positions.filter((_,i)=>i%3===0));
  const xs=rebuilt();
  assert.ok(xs.some(x=>x<.03) && xs.some(x=>x>.1));
  drop(.012);
  drain(f);
  const touched=rebuilt();
  assert.ok(touched.length && touched.every(x=>x<.03),'rebuilt the untouched bar');
});
test('falling from a lip onto a steep ramp redirects the spill along the ramp',()=>{
  const f=rain([
    -.012,.14,.08, 0,.14,.16, 0,.14,0,
    -.002,.04,0, -.002,.06,.16, .004,.13,.08,
  ]);
  for(let n=0;n<5;n++)f.emit({x:-.001,y:.16,z:.08,volume:1.5e-6});
  let reached=false;
  for(let t=0;t<100&&f.active();t++){
    f.advance(1/30);
    for(const p of f.parcels)if(p.glide && p.y<.09){
      reached=true;
      assert.ok(p.glide.target.y<=p.y+1e-7,'runoff climbed the steep side of the ramp');
    }
  }
  assert.ok(reached && !f.active() && f.patchCount('floor')>0);
  assert.ok(Math.abs(f.volume()-7.5e-6)<1e-13);
});

test('a raised rib separates the coating on both sides of a single clipped fan',()=>{
  const strip=(z,y,d,h)=>[0,y,z, 0,h,d, .105,h,d, .105,h,d, .105,y,z, 0,y,z];
  const f=rain([...plate(0,0,.105,.175,.249),...strip(.075,.249,.0825,.26),...strip(.0825,.26,.09,.249)]);
  const before=f.column(.04,.095).y;
  f.emit({x:.04,y:.35,z:.07,volume:1.5e-6});
  drain(f);
  assert.equal(f.column(.04,.095).y,before,'a single dose crossed a dry ridge');
  assert.ok(f.column(.04,.07).y>before);
  const s=f.footprints[0];
  let near=0,far=0;
  for(const [k] of s.takeDirtyBlocks(true)){
    const {positions:p,indices}=s.coatingTriangles(k);
    for(let i=0;i<indices.length;i+=3){
      const [a,b,c]=indices.slice(i,i+3).map(index=>index*3);
      const area=((p[b+2]-p[a+2])*(p[c]-p[a])-(p[b]-p[a])*(p[c+2]-p[a+2]))/2;
      const amount=area*((p[a+1]+p[b+1]+p[c+1])/3-before);
      if(Math.min(p[a+2],p[b+2],p[c+2])>.089)far+=amount;
      else near+=amount;
    }
  }
  assert.ok(Math.abs(near-1.5e-6)<1e-12 && Math.abs(far)<1e-13);
  f.emit({x:.04,y:.35,z:.095,volume:1.5e-6});
  drain(f);
  assert.ok(f.column(.04,.095).y>before);
});
test('a closed casting does not catch ash on the inner side of its lid',()=>{
  const g=metal([...plate(0,0,.11,.18,.2),0,.15,0, .11,.15,.18, 0,.15,.18, 0,.15,0, .11,.15,0, .11,.15,.18]);
  g.children[0].material.side=DoubleSide;
  const r=receivingSurface(g,'plate',new Box3().setFromObject(g),.035,new Map());
  const s=support.yardGrateSurface(r,.25);
  assert.ok(s.contact(.05,.05,.25));
  assert.equal(s.contact(.05,.05,.18),null);
  const x=Math.fround(.11)/2,z=Math.fround(.18)/2;
  assert.ok(!s.contact(x,z,.18),'a ray on the lid diagonal counted both triangles');
});

test('the grate reports the current bulk on metal as it fills and sheds, independent of the number of samples',()=>{
  for(const mesh of [false,true]){
    const root=metal(banks);
    const rec=receivingSurface(root,'grate',new Box3().setFromObject(root),.035,new Map());
    if(mesh)rec.createSurface=support.yardGrateSurface;
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25,receivers:[rec]});
    const grate=f.footprints[0];
    const dose=.00008;
    for(let i=0;i<4;i++)f.emit({x:.044,y:.35,z:.073,volume:dose,closed:dose/8});
    assert.equal(grate.bulkVolume,0,'airborne material does not count as a deposit');
    for(let i=0;i<300&&f.active();i++){
      f.advance(1/30);
      const stored=grate.occupied().reduce((v,c)=>v+(mesh ? c.volume : c.thickness*grate.cellArea(c)),0);
      assert.ok(Math.abs(stored-grate.bulkVolume)<1e-12);
    }
    assert.ok(!f.active() && grate.bulkVolume>0 && grate.bulkVolume<4*dose);
    const floor=f.patches('floor').reduce((v,c)=>v+c.volume,0);
    assert.ok(Math.abs(grate.bulkVolume+floor-4*dose)<1e-12);
  }
});

test('a free fall severs the old lip from the pressure at a lower ramp',()=>{
  const f=rain([-.012,.14,.08, 0,.14,.16, 0,.14,0, -.002,.04,0, -.002,.04,.16, .004,.13,.08]);
  const stock=()=>f.footprints[0].occupied().filter(c=>c.y>.135).reduce(
    ([v,h],c)=>[v+c.volume,h+c.closed],[0,0]);
  f.emit({x:-.001,y:.16,z:Math.fround(.08),volume:1.5e-6,closed:3e-7});
  for(let i=0;i<100 && f.parcels.some(p=>p.y>.12);i++)f.advance(1/30);
  const upper=stock();
  assert.ok(upper[0]>0 && f.active() && f.parcels.every(p=>p.y<.12));
  drain(f);
  assert.deepEqual(stock(),upper,'pressure crossed a free fall');
  const held=[...f.footprints[0].occupied(),...f.patches('floor')];
  assert.ok(Math.abs(held.reduce((s,c)=>s+c.volume,0)-1.5e-6)<1e-13);
  assert.ok(Math.abs(held.reduce((s,c)=>s+c.closed,0)-3e-7)<1e-13);
});

test('preloading a dry ridge on the near side cannot change the far side spill',()=>{
  const strip=(z,y,d,h)=>[0,y,z, 0,h,d, .063,h,d, .063,h,d, .063,y,z, 0,y,z];
  function fill(preload){
    const f=rain([...plate(0,0,.063,.105,.249),...strip(.045,.249,.0495,.275),...strip(.0495,.275,.054,.249)]);
    function pour(x,z){
      f.emit({x,y:.35,z,volume:1.5e-6});
      drain(f);
    }
    if(preload)pour(.024,.042);
    const floor=()=>f.patches('floor').reduce((s,c)=>s+c.volume,0);
    const floorStart=floor();
    const trace=[];
    for(let i=0;i<11;i++){
      pour(.021,.07);
      const y=f.column(.021,.07).y;
      assert.ok(y<.275);
      trace.push([y,floor()-floorStart]);
    }
    return trace;
  }
  assert.deepEqual(fill(true),fill(false));
});

function verticalRib(gap,reversed=false) {
  const root=new Group();
  for(const [y,z,h,d] of [[.075,.015,.01,.03],[.09+gap,.0275,.02,.002]]){
    const slab=new BoxGeometry(.03,h,d);
    slab.translate(.015,y,z);
    if(reversed && d===.002)for(let k=0;k<slab.index.count;k+=3){
      const first=slab.index.getX(k);
      slab.index.setX(k,slab.index.getX(k+1));
      slab.index.setX(k+1,first);
    }
    root.add(new Mesh(slab,new MeshBasicMaterial({side:DoubleSide})));
  }
  root.updateMatrixWorld(true);
  const grid=receivingSurface(root,'rib',new Box3().setFromObject(root),.035,new Map());
  grid.createSurface=support.yardGrateSurface;
  return createFlumpf({rail:null,receivers:[grid],poreFraction:.25});
}

for(const reversed of [false,true])test('flush rib divides the resting surface, reversed winding '+reversed,()=>{
  const f=verticalRib(0,reversed), s=f.footprints[0];
  const far=f.column(.0295,.029).y;
  f.depositColumn(.02,.02,1.5e-6);
  assert.ok(s.bulkVolume>0);
  assert.equal(f.column(.0295,.029).y,far,'ash spread underneath a solid rib');
  for(const [k] of s.takeDirtyBlocks(true)){
    const {positions,indices}=s.coatingTriangles(k);
    for(const i of indices)assert.ok(positions[i*3+2]<=.0265+1e-8,'a drawn triangle crosses the rib');
  }
});

for(const gap of [0,.001])test('a vertical wall blocks the entire glide with clearance '+gap,()=>{
  const f=verticalRib(gap);
  f.emit({x:.02,y:.14,z:.02,volume:1.5e-6,closed:3e-7});
  for(let i=0;i<300 && f.active();i++){
    f.advance(1/30);
    for(const p of f.parcels)if(p.glide){
      let a=p;
      const {target,cursor=0}=p.glide;
      for(const b of [...target.via.slice(cursor),target]){
        // Intersect the open interior of the solid box against the whole segment.
        let lo=0,hi=1;
        for(const [axis,min,max] of [['x',0,.03],['z',.0265,.0285],['y',.08+gap,.1+gap]]){
          const d=b[axis]-a[axis], l=min+1e-8-a[axis],h=max-1e-8-a[axis];
          if(!d){if(l>=0 || h<=0)hi=-1;continue;}
          lo=Math.max(lo,Math.min(l/d,h/d));hi=Math.min(hi,Math.max(l/d,h/d));
        }
        assert.ok(lo>=hi,'glide crossed a vertical side');
        a=b;
      }
    }
  }
  assert.ok(!f.active());
  const stored=[...f.footprints[0].occupied(),...f.patches('floor')];
  assert.ok(Math.abs(stored.reduce((n,c)=>n+c.volume,0)-1.5e-6)<1e-14);
  assert.ok(Math.abs(stored.reduce((n,c)=>n+c.closed,0)-3e-7)<1e-14);
  if(gap)assert.ok(Math.abs(f.column(.028,.0275,.0805).y-.08)<1e-7,'closed the underpass');
});

test('a steep face intercepts a fall but cannot supply an upright shelf of ash',()=>{
  const f=rain([0,.11,0, 0,.01,.0001, .04,.01,.0001]);
  assert.ok(f.column(.008,.00005).y>.05,'the steep face must still be hittable');
  f.emit({x:.008,y:.15,z:.00005,volume:1.5e-6,closed:3e-7});
  drain(f);
  assert.equal(f.footprints[0].bulkVolume,0);
  assert.ok(Math.abs(f.patches('floor').reduce((s,p)=>s+p.volume,0)-1.5e-6)<1e-14);
});

test('a floor shoe still cuts the bed beside a fixed grate',()=>{
  const f=rain();
  f.add('floor',.32,.32,.06*.64**2,0);
  const map=bakeUnderside(new Mesh(new BoxGeometry(.08,.02,.08)));
  const a=[.32,.05,.22],b=[.32,.05,.42],before=f.volume();
  const cut=f.sweep(a,b,map.radius,shoeSweep(map,a,b,0));
  assert.ok(cut.removed>0 && f.height('floor',.32,.32)<.05);
  assert.ok(f.floorHistory.sample(.32,.32)?.imprint);
  drain(f);
  assert.ok(Math.abs(f.volume()-before)<1e-12);
});

test('a split scrape packet shares its cut through a glide and a fresh fall',()=>{
  const f=rain(plate(0,0,.03,.03,.08));
  const samples=new Float32Array(4*imprintSide**2);
  samples.set([1,.5,0,-.5]);
  const footprint={u:.5/imprintSide,v:.5/imprintSide,x:.02,z:.01,samples};
  f.emit({x:.011,z:.013,y:.1,volume:8e-6,closed:1.6e-6});
  // Seed just the incoming work. The ordinary split, spill and fall run
  // unmodified, with no new scrape velocity after detachment.
  Object.assign(f.parcels[0],{fromScrape:true,footprint});
  let split=false,fall=false;
  for(let i=0;i<300 && f.active();i++){
    f.advance(1/30);
    if(f.parcels.length>1)split=true;
    for(const p of f.parcels){
      if(!p.glide && p.y<.08)fall=true;
      assert.equal(p.fromScrape,true);
      assert.equal(p.footprint,footprint);
      assert.ok(Math.abs(p.closed-.2*p.volume)<1e-14);
    }
  }
  assert.ok(!f.active() && split && fall && f.patchCount('floor')>0);
  assert.ok(Math.abs(f.volume()-9.6e-6)<1e-14);
});

test('an exhausted route preserves the blocked share and simultaneous floor landing for retry',()=>{
  const f=rain([0,.18,0, 0,.06,.1, .1,.06,.1]),s=f.footprints[0],real=s.transfer;
  // Force the exceptional no-route outcome on a steep ramp with zero room.
  s.transfer=()=>({blocked:true,startY:.1008});
  const v=1.5e-6,c=3e-7;
  f.emit({x:.033,y:.101,z:.066,volume:v,closed:c});
  f.emit({x:-.01,y:.001,z:.025,volume:v,closed:c});
  assert.throws(()=>f.advance(1/30),/blocked runoff/);
  assert.ok(f.active());
  assert.equal(f.parcels.length,1);
  assert.equal(f.parcels[0].closed,c);
  assert.ok(Math.abs(f.volume()-2*(v+c))<1e-14);
  assert.ok(Math.abs(f.patches('floor').reduce((s,p)=>s+p.volume,0)-v)<1e-14);
  s.transfer=real;
  drain(f);
  assert.ok(Math.abs(f.volume()-2*(v+c))<1e-14);
});

test('a floor scrape leaves an untouched metal receiver and its draw alone',()=>{
  const f=rain();
  f.add('floor',.32,.32,.06*.64**2,0);
  f.depositColumn(.05,.04,1.5e-6);
  drain(f);
  const draw=createSupportPatchSurface({batchFloor:true});
  try{
    draw.update(f);
    const mesh=draw.root.children.find(m=>m.userData.ashReceiver==='casting');
    const {material,geometry}=mesh,version=geometry.attributes.position.version;
    const map=bakeUnderside(new Mesh(new BoxGeometry(.08,.02,.08)));
    const a=[.32,.05,.22],b=[.32,.05,.42];
    assert.ok(f.sweep(a,b,map.radius,shoeSweep(map,a,b,0)).removed>0);
    draw.update(f);
    assert.ok(draw.root.children.includes(mesh),'casting was dropped');
    assert.ok(mesh.material===material && mesh.geometry===geometry);
    assert.equal(geometry.attributes.position.version,version);
  }finally{draw.dispose();}
});

// A V groove narrows to two flat ledges. A grain driven across the
// groove reaches the crease and must be able to turn along it.
test('a spill between steep faces can walk the crease to a shallow end',()=>{
  const a=[.04,.08,.02],b=[.04,.08,.08],left=[.02,.11,.05],right=[.06,.11,.05];
  const f=rain([...left,...b,...a,...a,...b,...right,
    ...plate(0,.08,.08,.05,.08),...plate(0,-.03,.08,.05,.08)]);
  f.emit({x:.035,y:.12,z:.05,volume:1.5e-6,closed:3e-7});
  drain(f);
  const s=f.footprints[0];
  assert.ok(Math.abs(s.bulkVolume-1.5e-6)<1e-13);
  assert.ok(Math.abs(s.occupied().reduce((v,c)=>v+c.closed,0)-3e-7)<1e-13);
  assert.ok(s.occupied().every(c=>c.z<=.02 || c.z>=.08-1e-8));
});

// Four steep faces meet at a low point. The crease climbs 8.3 mm to
// either end. A skid across the valley keeps arriving at the same wall.
test('a trapped fragment can turn up the shallow crease without building on either wall',()=>{
  const a=[0,.0883,-.01],b=[0,.0883,.01],l=[-.01,.1,0],r=[.01,.1,0],p=[0,.08,0];
  const f=rain([...l,...b,...p,...l,...p,...a,...a,...p,...r,...p,...b,...r,
    ...plate(-.04,.01,.08,.05,.0883),...plate(-.04,-.06,.08,.05,.0883)]);
  f.emit({x:0,y:.12,z:0,volume:1.5e-6,closed:3e-7});
  drain(f);
  const s=f.footprints[0];
  assert.ok(Math.abs(s.bulkVolume-1.5e-6)<1e-13);
  assert.ok(Math.abs(s.occupied().reduce((v,c)=>v+c.closed,0)-3e-7)<1e-13);
  assert.ok(s.occupied().every(c=>Math.abs(c.z)>=.01-1e-8));
});

test('the comb can work a bed beside either grate, with no ghost stroke on restart',async t=>{
  t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>({scene:metal(banks)}));
  let tick,view,selected,comb;
  const session={attach(root,{metadata}){if(metadata.source==='flumpf:comb')comb=root;return {id:metadata.source};},
    setView(p){view=p;},readView:()=>view,onFrame(f){tick=f;},redraw(){},dispose(){}};
  const host={scene:{open:()=>session,ground:()=>({height:0}),refreshPresentation(){},select(id){selected=id;}}};
  const app=await yard.create({host,inputs:{detail:'grate-scrape',meshGrate:true},record(){}});
  try{
    const o=app.operations;
    const initial=o.setFallout(false);
    assert.equal(initial.toolId,'flumpf:comb');
    assert.equal(selected,initial.toolId);
    assert.equal(initial.workedFloor,true);
    assert.equal(initial.meshGrate,true);
    const start=comb.position.clone();
    const cut=o.moveTool([-.32,.008,1.84]);
    assert.ok(cut.lastScrape.compacted>0 && cut.lastScrape.removed>0);
    assert.ok(Math.abs(initial.volume-cut.volume)<1e-10);
    assert.equal(o.setSurfaceView('sliding').surfaceView,'sliding');
    const reset=o.setMeshGrate(false);
    assert.equal(reset.meshGrate,false);
    assert.equal(reset.lastScrape,null);
    assert.equal(reset.volume,initial.volume);
    assert.deepEqual(comb.position,start);
    tick({deltaSeconds:.05});
    assert.equal(app.read().lastScrape,null);
    comb.position.z=1.78;
    tick({deltaSeconds:.05});
    assert.ok(app.read().lastScrape.removed>0);
    assert.equal(o.reset().lastScrape,null);
    assert.deepEqual(comb.position,start);
    assert.equal(o.setMeshGrate(true).meshGrate,true);
  }finally{await app.dispose();}
});

// The ledge and ramp share only part of one edge. A glide must meet
// the support before the small offset used to resume free fall.
for(const kind of ['bare','coated','sloping','rising','gap','overhead']){
  test('ramp detachment checks the '+kind+' ledge before dropping',()=>{
    const ledge=plate(kind==='gap' ? .021 : .02,0,.03,.05,kind==='overhead' ? .095 : .08);
    if(kind==='sloping')for(let i=0;i<ledge.length;i+=3)if(ledge[i]>.02)ledge[i+1]=.0725;
    if(kind==='rising')for(let i=0;i<ledge.length;i+=3)if(ledge[i]>.02)ledge[i+1]=.0803;
    const f=rain([0,.11,.01, 0,.11,.04, .02,.08,.04, .02,.08,.04, .02,.08,.01, 0,.11,.01,...ledge]);
    if(kind==='coated'){
      f.emit({x:.026,z:.02,y:.09,volume:1.5e-6});
      drain(f);
    }
    const s=f.footprints[0],prior=s.bulkVolume;
    const catches=kind!=='gap' && kind!=='overhead';
    f.emit({x:.015,z:.02,y:.12,volume:1.5e-6,closed:3e-7});
    let seen=false;
    for(let i=0;i<300 && f.active();i++){
      f.advance(1/30);
      for(const grain of f.parcels){
        const to=grain.glide?.target;
        if(to?.x>.02 && to.x<.020001){
          seen=true;
          assert.equal(!!to.shed,!catches,'transition onto '+kind);
        }
        if(catches)assert.ok(grain.y>=.08-(grain.x-.02)*.25-1e-8 || grain.x<.02);
      }
    }
    assert.ok(seen && !f.active());
    assert.ok(Math.abs(s.bulkVolume-prior-(catches ? 1.5e-6 : 0))<1e-13);
    const landed=catches ? s.occupied() : f.patches('floor');
    assert.ok(Math.abs(landed.reduce((n,c)=>n+c.closed,0)-3e-7)<1e-13);
  });
}

// Replay the actual yard tool on its 24 mm bed, with no time for material
// to land between observations of the same forward motion.
function combStroke(x,segments,travelX=0){
  const dt=1/30;
  const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
  const before=.024*f.tileSize**2;
  f.add('floor',-.32,1.6,before,0);
  const tool=makeYardShoe(0);
  tool.root.position.x=tool.pose.position[0]=x;
  let compacted=0,removed=0,packets=0;
  for(let i=1;i<=segments;i++){
    tool.root.position.x=x+travelX*i/segments;
    tool.root.position.z=1.21+.63*i/segments;
    const stroke=moveShoe(f,tool,0);
    compacted+=stroke.compacted;
    removed+=stroke.removed;
    packets+=stroke.packets;
    assert.equal(packets,f.parcels.length,'only count new packets on continuation');
    assert.ok(Math.abs(before-f.volume())<1e-12);
  }
  for(let i=0;i*dt<1 && f.active();i++)f.advance(dt);
  assert.ok(!f.active());
  const bank=[];
  for(let i=-16;i<0;i++)for(let j=32;j<48;j++)bank.push(f.height('floor',(i+.5)*f.pitch,(j+.5)*f.pitch));
  tool.root.position.set(x,.004,1.33);
  const second=moveShoe(f,tool,0);
  const work=f.parcels.reduce((sum,p)=>sum+p.volume*p.footprint.samples.reduce((s,m,k)=>s+(k%4===1 ? m : 0),0),0);
  assert.ok(Math.abs(before-f.volume())<1e-12);
  return {compacted,removed,bank,retaken:second.removed,work};
}

test('only the three teeth compact the bed as the bridge crosses a cell centre',()=>{
  for(const x of [-.32,-.30,-.28]){
    const {compacted,removed}=combStroke(x,1);
    assert.ok(Math.abs(compacted+removed-.0011712)<1e-9);
    const ratio=compacted/(compacted+removed);
    assert.ok(Math.abs(ratio-.25*.008/.04)<1e-6,'packing fraction at '+x+' was '+ratio);
  }
});

for(const dx of [0,.12])test('continuous comb motion preserves banks and return pickup, lateral travel '+dx,()=>{
  const once=combStroke(-.32,1,dx);
  assert.ok(once.work>0 && once.retaken>0);
  for(const n of [2,4,8,16]){
    const split=combStroke(-.32,n,dx);
    const error=Math.max(...split.bank.map((h,i)=>Math.abs(h-once.bank[i])));
    assert.ok(error<1e-7,n+' events changed a bank by '+error+' m');
    for(const k of ['compacted','removed','retaken','work'])
      assert.ok(Math.abs(split[k]-once[k])<1e-8,k+' at '+n+' events '+[once[k],split[k]]);
  }
});

for(const [w,roof] of [[.012,false],[.016,false],[.016,true]])test(`partial landings in a rising ${1000*w} mm trough drain${roof ? " under a roof" : ""}`,()=>{
  const points=[];
  const quad=(a,b,c,d)=>points.push(...a,...b,...c,...c,...d,...a);
  const p=(k,x,h=0)=>[x,.08+.0075*k+h,.015*k];
  for(let k=0;k<12;k++){
    quad(p(k,0),p(k+1,0),p(k+1,w),p(k,w));
    quad(p(k,-.01,.04),p(k+1,-.01,.04),p(k+1,0),p(k,0));
    quad(p(k,w),p(k+1,w),p(k+1,w+.01,.04),p(k,w+.01,.04));
  }
  quad(p(0,0),p(0,w),[w,.12,-.01],[0,.12,-.01]);
  if(roof)points.push(...plate(-.02,-.03,.056,.032,.20));
  const f=rain(points),s=f.footprints[0],volume=6e-6,closed=1.2e-6;
  const limit=.0825+.85*Math.cbrt(volume);
  for(let n=1;n<=2;n++){
    f.emit({x:w/2,y:.15,z:.005,volume,closed});
    drain(f);
    assert.ok(Math.abs(f.volume()-n*(volume+closed))<1e-12);
    const stock=s.occupied();
    assert.ok(stock.length && f.patchCount('floor')>0);
    const all=[...stock,...f.patches('floor')];
    assert.ok(Math.abs(all.reduce((v,c)=>v+c.closed,0)-n*closed)<1e-13);
    const peak=Math.max(...stock.map(c=>c.y+c.thickness));
    assert.ok(peak<=limit,'pressed up the dry slope to '+peak+' past '+limit);
  }
});

test('a comb keeps throwing to the sides through a live drag, even before its first landing',()=>{
  function drag(steps,events,mode='level'){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
    f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
    const amount=f.volume(), tool=makeYardShoe(0);
    const count=(steps||1)*events;
    let moved=0;
    for(let k=1;k<=count;k++){
      const t=k/count, wave=Math.sin(t*Math.PI);
      const x=-.32+(mode==='bow' ? .0005*wave : 0);
      const y=.008+(mode==='dip' ? .0001*wave : mode==='descend' ? -.004*t : 0);
      tool.root.position.set(x,y,1.21+.63*t);
      if(mode==='yaw')tool.root.rotation.y=.1*Math.PI/180*t;
      moved+=moveShoe(f,tool,0).removed;
      if(steps && k%events===0)f.advance(1/30);
      assert.ok(Math.abs(f.volume()-amount)<1e-12);
    }
    const air=f.parcels.reduce((v,p)=>v+p.volume,0);
    drain(f);
    const trough=f.height('floor',-.42,1.54),lip=f.height('floor',-.30,1.54);
    tool.root.position.set(-.32,.004,1.33);
    const pickup=moveShoe(f,tool,0).removed;
    assert.ok(Math.abs(f.volume()-amount)<1e-12);
    return {moved,air,trough,lip,pickup};
  }
  const reference=drag(0,1);
  const quick=drag(3,2);
  assert.ok(Math.abs(quick.air-quick.moved)<1e-12,'comparison ends before the first landing');
  assert.ok(Math.abs(reference.pickup-quick.pickup)<1e-9,'unlanded ash changed the return '+quick.pickup);
  for(const mode of ['level','bow','dip','descend','yaw']){
    const live=drag(15,2,mode);
    // The two half-covered cells under this tooth average 16 mm after
    // the 8 mm cut. The untouched bed beside it starts at 24 mm.
    assert.ok(live.trough<.018 && live.lip>.030,mode+' lost the bank '+JSON.stringify(live));
    assert.ok(live.pickup<reference.pickup*1.2,mode+' refilled the track '+live.pickup);
  }
});

for(const [kind,y0,y1,dz] of [
  ['disk',.020,.008,.05],['disk',.035,.008,.05],
  ['disk',.008,.020,.05],['disk',.008,.035,.05],
  ['comb',.024,.008,.08],['comb',.020,.004,.015],
])test(`${kind} keeps banks outside the active cut on a ${y0} to ${y1} m stroke`,()=>{
  const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
  f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
  const amount=f.volume(),z=kind==='comb' ? 1.40 : 1.6;
  const sole=kind==='comb' ? makeYardShoe(0).reference :
    bakeUnderside(new Mesh(new CylinderGeometry(.16,.16,.072,48).translate(0,.036,0)));
  const from=[-.32,y0,z],to=[-.32,y1,z+dz];
  const {removed}=f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0));
  assert.ok(removed>0);
  let refill=0,gap=0;
  for(const p of f.parcels){
    const i=Math.floor(p.x/f.pitch),j=Math.floor(p.z/f.pitch);
    if(f.height('floor',(i+.5)*f.pitch,(j+.5)*f.pitch)<.024-1e-8)refill+=p.volume;
    if(i===-8 && j===36 && p.vx>0)gap+=p.volume;
  }
  assert.equal(refill,0,'ejected into the cut');
  if(kind==='comb')assert.ok(gap>0,'raised bridge closed the missing tooth');
  drain(f);
  assert.ok(Math.abs(f.volume()-amount)<1e-12);
});

for(const kind of ['disk','blade'])test(kind+' pushes a leading bank as well as shedding to the sides',()=>{
  const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
  f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
  const amount=f.volume();
  const shape=kind==='disk' ? new CylinderGeometry(.16,.16,.072,48) : new BoxGeometry(.32,.072,.08);
  const sole=bakeUnderside(new Mesh(shape.translate(0,.036,0)));
  const from=[-.32,.008,1.46],to=[-.32,.008,1.56];
  const {removed}=f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0));
  const front=f.parcels.filter(p=>p.vz>0 && p.z>to[2]).reduce((v,p)=>v+p.volume,0);
  assert.ok(removed>0 && front>0 && front<removed,'leading share '+front/removed);
  drain(f);
  assert.ok(Math.abs(f.volume()-amount)<1e-12);
});

test('a glide down into a valley cannot spend the descent climbing a dry ramp',()=>{
  const points=[],w=.016;
  const quad=(a,b,c,d)=>points.push(...a,...b,...c,...c,...d,...a);
  const p=(k,x,h=0)=>[x,.08+.0075*Math.abs(k)+h,.015*k];
  for(let k=-8;k<12;k++){
    quad(p(k,0),p(k+1,0),p(k+1,w),p(k,w));
    quad(p(k,-.01,.04),p(k+1,-.01,.04),p(k+1,0),p(k,0));
    quad(p(k,w),p(k+1,w),p(k+1,w+.01,.04),p(k,w+.01,.04));
  }
  const f=rain(points),volume=6e-6,closed=1.2e-6;
  f.emit({x:w/2,y:.16,z:-.10,volume,closed});
  let low=Infinity;
  for(let k=0;k<300 && f.active();k++){
    f.advance(1/30);
    for(const p of f.parcels){
      if(!p.glide)continue;
      low=Math.min(low,p.y,p.glide.target.startY);
      assert.ok(p.y<=low+.85*Math.cbrt(volume)+1e-7,'climbed from '+low+' to '+p.y);
    }
  }
  assert.ok(!f.active() && low<.09,'did not run through the valley '+low);
  assert.ok(Math.abs(f.volume()-volume-closed)<1e-12);
});

test('a diagonal drag keeps the space between teeth open as ash starts landing',()=>{
  function cross(steps){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
    f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
    const shoe=makeYardShoe(0),amount=f.volume();
    for(let k=1;k<=steps;k++){
      shoe.root.position.set(-.32+.12*k/steps,.008,1.21+.63*k/steps);
      moveShoe(f,shoe,0);
      f.advance(1/30);
    }
    drain(f);
    assert.ok(Math.abs(f.volume()-amount)<1e-12);
    shoe.root.position.set(-.32,.004,1.33);
    return moveShoe(f,shoe,0).removed;
  }
  const reference=cross(1);
  assert.ok(reference>0);
  for(const steps of [8,15,30]){
    const pickup=cross(steps);
    assert.ok(Math.abs(pickup-reference)<1e-8,'refilled on the diagonal at '+steps+' steps '+pickup+' vs '+reference);
  }
});

test('a yawed comb still holds its furrows when cuts arrive on different ticks',()=>{
  const sole=makeYardShoe(0).reference;
  function pickup(yaw,steps){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
    f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
    let from=[-.32,.008,1.21];
    for(let k=1;k<=steps;k++){
      const to=[-.32,.008,1.21+.63*k/steps];
      f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,yaw));
      f.advance(1/30);
      from=to;
    }
    drain(f);
    const to=[-.32,.004,1.33];
    return f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,yaw)).removed;
  }
  for(const yaw of [Math.PI/6,Math.PI/4]){
    const once=pickup(yaw,1),live=pickup(yaw,15);
    assert.ok(once>0 && live<once*1.2,'pickup at '+yaw+' changed from '+once+' to '+live);
  }
});

for(const kind of ['disk','blade'])test(kind+' leaves the advancing bank ahead of a level stroke, including over bare stripes',()=>{
  const shape=kind==='disk' ? new CylinderGeometry(.16,.16,.072,48) : new BoxGeometry(.32,.072,.08);
  const sole=bakeUnderside(new Mesh(shape.translate(0,.036,0)));
  for(const steps of [0,3,15,30]){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
    if(steps)f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
    else{
      // The transverse groove is empty before the crossing.
      for(let i=-16;i<0;i++)for(let j=32;j<48;j++)if(j!==38)
        f.add('floor',(i+.5)*f.pitch,(j+.5)*f.pitch,.024*f.pitch**2);
    }
    const amount=f.volume();
    let from=[-.32,.008,1.28],moved=0;
    const n=steps||1;
    for(let k=1;k<=n;k++){
      const to=[-.32,.008,1.28+.46*k/n];
      moved+=f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0)).removed;
      if(steps)f.advance(1/30);
      assert.ok(Math.abs(f.volume()-amount)<1e-12);
      from=to;
    }
    drain(f);
    for(let j=33;j<42;j++){
      const h=f.height('floor',-.32,(j+.5)*f.pitch);
      assert.ok(h<=.010,steps+' steps dropped the leading bank into the track at '+j+' height '+h);
    }
    const tip=from[2]+(kind==='disk'?.16:.04);
    assert.ok(f.height('floor',-.32,tip+.025)>.024,'missing leading bank');
    assert.ok(f.height('floor',-.14,1.46)>.024,'missing side bank');
    assert.ok(moved>0 && Math.abs(f.volume()-amount)<1e-12);
  }
});

test('a shallow curve through the bed does not release the bank at each frame boundary',()=>{
  const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
  const sole=bakeUnderside(new Mesh(new BoxGeometry(.32,.072,.08).translate(0,.036,0)));
  f.add('floor',-.32,1.6,.024*f.tileSize**2,0);
  const amount=f.volume();
  let from=[-.32,.008,1.28];
  for(let k=1;k<=30;k++){
    const wave=Math.sin(Math.PI*k/30);
    const to=[-.32+.0005*wave,.008+.0001*wave,1.28+.46*k/30];
    f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0));
    if(k%2===0)f.advance(1/30);
    assert.ok(Math.abs(f.volume()-amount)<1e-12);
    from=to;
  }
  drain(f);
  for(let j=33;j<42;j++)assert.ok(f.height('floor',-.32,(j+.5)*f.pitch)<=.010,'refilled at '+j);
  assert.ok(f.height('floor',-.32,1.82)>.024);
  assert.ok(Math.abs(f.volume()-amount)<1e-12);
});
