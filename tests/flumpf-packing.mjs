import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlumpf} from '../ash/support-patches.mjs';
import {BoxGeometry, Mesh} from '../lib/three.core.js';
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
import {preparePacking} from '../experiments/flumpf-packing-fixture.mjs';

test('equal-height sources deliver equal mass, then the same intrusion distinguishes the landed samples',()=>{
  const field=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const comparison=preparePacking(field,sole);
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
  assert.ok(b.ejected>0 && a.ejected<b.ejected*.02);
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
