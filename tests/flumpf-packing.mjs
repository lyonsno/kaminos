// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlumpf} from '../ash/support-patches.mjs';
import {moveShoe} from '../experiments/flumpf-shoe-fixture.mjs';
import {preparePacking} from '../experiments/flumpf-packing-fixture.mjs';
import {BoxGeometry,CylinderGeometry,Mesh} from '../lib/three.core.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';

const sole=bakeUnderside(new Mesh(new BoxGeometry(.24,.02,.24).translate(0,.01,0)));
const near=(a,b)=>assert.ok(Math.abs(a-b)<2e-9,`${a} != ${b}`);
function stroke(f,from,to){
  return f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0));
}
test('a fresh bed yields before it ejects mass, then a sideways pickup carries the lost pore space',()=>{
  const f=createFlumpf({tileSize:.1,depth:0,rail:null,poreFraction:.25});
  f.add('floor',.05,.05,.0004);
  const first=stroke(f,[.05,.06,.05],[.05,.03,.05]);
  near(first.removed,0);
  near(first.compacted,.0001);
  near(f.volume(),.0004);
  near(f.height('floor',.05,.05),.03);
  const second=stroke(f,[.05,.06,.05],[.05,.025,.05]);
  near(second.compacted,0);
  near(second.removed,.00005);
  stroke(f,[-.15,0,.05],[.20,0,.05]);
  near(f.height('floor',.05,.05),0);
  near(f.parcels.reduce((v,p)=>v+p.closed,0),.0001);
  near(f.volume(),.0004);
  for(let i=0;i<120 && f.active();i++)f.advance(1/60);
  assert.equal(f.parcels.length,0);
  near(f.patches('floor').reduce((sum,c)=>sum+c.closed,0),.0001);
  near(f.volume(),.0004);
});

test('equal-height sources deliver equal mass, then the same intrusion distinguishes the landed samples',()=>{
  const field=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const disk=bakeUnderside(new Mesh(new CylinderGeometry(.16,.16,.072,48).translate(0,.036,0)));
  const comparison=preparePacking(field,disk);
  const [left,right]=comparison.read().sourceHeights;
  near(left,right);
  const mass=field.volume();
  comparison.transfer();
  near(field.volume(),mass);
  assert.throws(()=>comparison.press(),/settle/);
  const [loose,packed]=comparison.read().doses;
  near(loose.mass,packed.mass);
  assert.ok(loose.bulk>packed.bulk*1.20);
  assert.ok(packed.closed>loose.closed);
  for(let i=0;i<600 && field.active();i++) field.advance(1/60);
  assert.equal(field.active(),false);
  near(field.volume(),mass);
  assert.equal(field.floorHistory.sample(-.59,.41),null);
  assert.equal(field.floorHistory.sample(.61,.41),null);
  comparison.press();
  const [a,b]=comparison.read().presses;
  near(a.intrusion,b.intrusion);
  assert.ok(a.compacted>0 && b.compacted<a.compacted*.02);
  assert.ok(b.ejected>0);
  assert.equal(a.ejected,0,'a purely compacting press should release no airborne dust');
  near(field.volume(),mass);
  assert.throws(()=>comparison.transfer(),/Reset/);
});

test('roof runoff and rail shedding retain the packing of a moving parcel',()=>{
  const receiver={id:'roof',pitch:.02,width:3,depth:3,minX:.20,minZ:.20,sample:()=>.28};
  const f=createFlumpf({rail:{x:0,y:.24,z:0,radius:.04,length:.6},receivers:[receiver],poreFraction:.25});
  for(const [x,z] of [[0,.01],[.23,.23]]) f.emit({x,z,y:.4,volume:.0006,closed:.0002});
  for(let i=0;i<1000 && f.active();i++) f.advance(1/60);
  assert.equal(f.active(),false);
  const patches=[...f.patches('floor'),...f.patches('rail')];
  assert.ok(f.settlement().railShedVolume>0 && f.settlement().footprintShedVolume>0);
  near(patches.reduce((n,p)=>n+p.closed,0)+f.footprints[0].occupied().reduce((n,c)=>n+c.closed,0),.0004);
  near(f.volume(),.0016);
});

test('equal-height neighbors keep different packing, and a mixed deposit yields only its remaining room',()=>{
  const f=createFlumpf({tileSize:.4,depth:1,rail:null,poreFraction:.25});
  const pitch=f.pitch, area=pitch*pitch;
  // Fill four siblings to the same bulk depth. Two are loose, one packed,
  // and one is an equal-bulk mixture assembled by two independent landings.
  for(const [x,z,ratio] of [[.1,.1,0],[.3,.1,1/3],[.1,.3,0],[.3,.3,0],[.3,.3,1/3]]) {
    const bulk=(x===.3 && z===.3 ? .02 : .04)*area;
    f.emit({x,z,y:.1,volume:bulk,closed:bulk*ratio});
  }
  while(f.active()) f.advance(1/60);
  near(f.height('floor',.1,.1),f.height('floor',.3,.3));
  near(f.packingAt('floor',.1,.1),0);
  near(f.packingAt('floor',.3,.1),1);
  near(f.packingAt('floor',.3,.3),.5);
  assert.equal(f.patchCount('floor'),4);
  const mass=f.volume();
  const result=stroke(f,[.3,.06,.3],[.3,.03,.3]);
  near(result.compacted,.005*area);
  near(result.removed,.005*area);
  near(f.volume(),mass);
});

test('splitting one diagonal tool motion preserves the carried state and the next press',()=>{
  function run(segments) {
    const f=createFlumpf({tileSize:.1,depth:0,rail:null,poreFraction:.25});
    f.add('floor',.05,.05,.0004);
    const root=new Mesh(new BoxGeometry(.24,.02,.24).translate(0,.01,0));
    const map=bakeUnderside(root);
    const start=[.04,.06,.05],end=[.06,.02,.05];
    const tool={id:'flat',root,reference:map,map,pose:{position:start,yaw:0,pitch:0,roll:0,scale:[1,1,1]}};
    for(let i=1;i<=segments;i++){
      root.position.fromArray(start.map((v,k)=>v+(end[k]-v)*i/segments));
      moveShoe(f,tool,0);
    }
    const retained=f.patches('floor')[0].closed, carried=f.parcels.reduce((v,p)=>v+p.closed,0);
    const next=stroke(f,[.05,.06,.05],[.05,.019,.05]);
    return [retained,carried,next.removed,next.compacted,f.volume()];
  }
  const whole=run(1), subdivided=run(32);
  whole.forEach((v,i)=>near(v,subdivided[i]));
});

test('a raised runner compacts the bed even when another foot reaches bare ground',()=>{
  const tool=new Mesh(new BoxGeometry(.12,.02,.038).translate(0,.01,-.08));
  tool.add(new Mesh(new BoxGeometry(.12,.02,.038).translate(0,.04,.08)));
  const map=bakeUnderside(tool);
  const f=createFlumpf({tileSize:.16,depth:3,rail:null,poreFraction:.25});
  for(let i=-6;i<6;i++) for(let j=-6;j<6;j++) f.add('floor',(i+.5)*.02,(j+.5)*.02,.04*.02**2);
  const from=[-.24,0,0],to=[.24,0,0];
  f.sweep(from,to,map.radius,shoeSweep(map,from,to,0));
  near(f.height('floor',.01,-.07),0);
  assert.ok(f.packingAt('floor',.01,.07)>0,'the shallow runner kneads the ash beneath its own path');
});

test('pressing a tapered raised deposit flush accounts for the entire retained column',()=>{
  const pitch=.04,amount=.012*pitch**2;
  const f=createFlumpf({rail:null,poreFraction:.25,floorHistory:true,
    receivers:[{id:'lip',minX:0,minZ:0,pitch,width:6,depth:6,sample:()=>.25}]});
  assert.equal(f.column(.10,.10).y,.25,'an unbounded downward query returns the height of bare metal');
  f.depositColumn(.10,.10,amount,1);
  const from=[.10,.31,.10],to=[.10,.25,.10];
  const first=stroke(f,from,to);
  near(first.removed+first.compacted,amount);
  near(f.footprints[0].locate(.10,.10).thickness,0);
  near(f.volume(),amount);
  const second=stroke(f,from,to);
  near(second.compacted+second.removed,0);
});

test('a partial flat press caps a raised crown between probes in both the drawn and receiving surface',async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const {Raycaster,Vector3}=await import('../lib/three.core.js');
  for(const floorHistory of [true,false]){
    const f=createFlumpf({rail:null,poreFraction:.25,floorHistory,
      receivers:[{id:'lip',minX:0,minZ:0,pitch:.04,width:6,depth:6,sample:()=>.25}]});
    const amount=.012*.04**2, height=.256, from=[.10,.31,.10],to=[.10,height,.10];
    f.depositColumn(.10,.10,amount,1);
    assert.ok(f.column(.10,.10).y>height+.005);
    assert.ok(stroke(f,from,to).compacted>0);
    const draw=createSupportPatchSurface();
    try{
      draw.update(f);draw.root.updateMatrixWorld(true);
      for(const [x,z] of [[.1,.1],[.098,.101],[.102,.097],[.095,.095]]){
        const y=f.column(x,z).y;
        assert.ok(y<=height+1e-7 && y>.251,'a partial press should leave a coat below the sole, including at the crown');
        const ray=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0));
        const hit=ray.intersectObject(draw.root,true)[0];
        assert.ok(hit && Math.abs(hit.point.y-y)<1e-6,'the drawn and receiving heights agree inside the pressed patch');
      }
      near(stroke(f,from,to).compacted,0);
      stroke(f,from,[.10,.25,.10]);
      near(f.footprints[0].locate(.10,.10).thickness,0);
      near(f.volume(),amount);
    }finally{draw.dispose();}
  }
});

for (const slope of [0,.25]) test('a shallow sole clips only the intersecting part of a raised pile, slope '+slope,async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const {Raycaster,Vector3}=await import('../lib/three.core.js');
  const pitch=.04, crown=.012, amount=crown*pitch**2;
  const base=x=>.25+slope*(x-.1);
  const f=createFlumpf({rail:null,poreFraction:.25,receivers:[
    {id:'lip',minX:0,minZ:0,width:6,depth:6,pitch,sample:base},
  ]});
  f.depositColumn(.1,.1,amount,1);
  const clearance=slope ? .006 : .010;
  const y=.25+clearance, from=[.1,.31,.1], to=[.1,y,.1];
  const samples=[];
  for (let i=0;i<21;i++) for (let j=0;j<21;j++) {
    const x=.081+i*.0019, z=.081+j*.0019;
    samples.push({x,z,before:f.column(x,z).y});
  }
  const first=stroke(f,from,to);
  assert.ok(first.compacted>0,'the sole must work the area above its elevation');
  if (!slope) {
    // The cut and original square pyramids are similar. Their volume ratio is cubic.
    near(first.removed+first.compacted,amount*(1-clearance/crown)**3);
  }
  const draw=createSupportPatchSurface();
  try {
    draw.update(f);
    draw.root.updateMatrixWorld(true);
    const ray=new Raycaster(new Vector3(),new Vector3(0,-1,0));
    for (const {x,z,before} of samples) {
      const expected=Math.max(base(x),Math.min(before,y));
      const actual=f.column(x,z).y;
      assert.ok(Math.abs(actual-expected)<1e-6,'clipped coat at '+[x,z]+': '+actual+' vs '+expected);
      ray.ray.origin.set(x,1,z);
      const hit=ray.intersectObject(draw.root,true)[0];
      if (expected>base(x)+1e-6) assert.ok(hit && Math.abs(hit.point.y-actual)<1e-6,'the drawn coat follows the same cut');
    }
    const again=stroke(f,from,to);
    near(again.compacted+again.removed,0);
    near(f.volume(),amount);
  } finally {draw.dispose();}
});

test('fresh fallout fills a deep press without lowering its shoulder or a jump when its optical mark fades',async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const {Raycaster,Vector3}=await import('../lib/three.core.js');
  const pitch=.04, area=pitch*pitch;
  const f=createFlumpf({rail:null,poreFraction:.25,receivers:[
    {id:'lip',minX:0,minZ:0,width:6,depth:6,pitch,sample:()=>.25},
  ]});
  f.depositColumn(.1,.1,.04*area,1);
  stroke(f,[.1,.31,.1],[.1,.26,.1]);
  const points=[.082,.10], heights=()=>points.map(x=>f.column(x,.10).y);
  let last=heights();
  const draw=createSupportPatchSurface();
  const ray=new Raycaster(new Vector3(),new Vector3(0,-1,0));
  let added=0;
  try {
    for (const dose of [.001,.01099,.00002,.005,.006]) {
      added+=dose;
      f.depositColumn(.1,.1,dose*area,1);
      const next=heights();
      draw.update(f);
      draw.root.updateMatrixWorld(true);
      for(let i=0;i<points.length;i++) {
        assert.ok(next[i]>=last[i]-1e-7,'fallout lowered a surviving ash surface');
        if (dose===.00002) assert.ok(next[i]-last[i]<.0002,'physical height jumped at optical burial');
        ray.ray.origin.set(points[i],1,.10);
        const hit=ray.intersectObject(draw.root,true)[0];
        assert.ok(hit && Math.abs(hit.point.y-next[i])<1e-6,'freshly covered material must draw where it receives');
      }
      last=next;
    }
    near(f.volume(),(.04+added)*area);
  } finally {draw.dispose();}
});

test('a dusting covers metal exposed by a level scraper on a slope and survives a second shallower touch',async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const {Raycaster,Vector3}=await import('../lib/three.core.js');
  const pitch=.04, area=pitch**2, base=x=>.25+.25*(x-.1);
  const f=createFlumpf({rail:null,poreFraction:.25,receivers:[
    {id:'lip',minX:0,minZ:0,width:6,depth:6,pitch,sample:base},
  ]});
  f.depositColumn(.1,.1,.012*area);
  const press=y=>stroke(f,[.1,.31,.1],[.1,y,.1]);
  press(.25);
  const x=.1125,z=.1025,bare=f.column(x,z).y;
  assert.ok(Math.abs(bare-base(x))<1e-7);
  f.depositColumn(x,z,.001*area);
  const fresh=f.column(x,z).y;
  assert.ok(fresh>bare+.000001,'new powder must appear above exposed metal');
  const samples=[];
  for(let i=0;i<23;i++)for(let j=0;j<17;j++) {
    const x=.081+.038*i/22,z=.081+.038*j/16;
    samples.push({x,z,prior:f.column(x,z).y});
  }
  const y=(fresh+bare)*.5;
  press(y);
  const draw=createSupportPatchSurface(), ray=new Raycaster(new Vector3(),new Vector3(0,-1,0));
  try {
    draw.update(f);draw.root.updateMatrixWorld(true);
    for(const {x,z,prior} of samples) {
      const expected=Math.max(base(x),Math.min(prior,y));
      assert.ok(Math.abs(f.column(x,z).y-expected)<1e-6,'second touch changed untouched or bare material');
      if(expected>base(x)+1e-6){
        ray.ray.origin.set(x,1,z); const hit=ray.intersectObject(draw.root,true)[0];
        assert.ok(hit && Math.abs(hit.point.y-expected)<1e-6,'drawn recoat disagrees with its receiving height');
      }
    }
    const again=press(y);
    near(again.removed+again.compacted,0);
    near(f.volume(),.013*area);
  } finally {draw.dispose();}
});
