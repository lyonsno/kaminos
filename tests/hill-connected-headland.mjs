// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as headland from '../experiments/hill-terrain/headland.mjs';

test('reach length changes the attack on a single formation, including a dry control',async()=>{
 assert.equal(typeof headland.prescribeHeadland,'function');
 const old=headland.prescribeHeadland({resolution:49});
 assert.equal(old.config.resolution,49,'erosion resolution can change without moving the geology');
 const {createBank,cutBank,depositLoad}=await import('../experiments/hill-terrain/connected-bank.mjs');
 const short=createBank(49),long=createBank(49),dry=createBank(49);
 assert.deepEqual(short.ground.heights,long.ground.heights);
 const history=(bank,reach)=>{
  const ids=new Set();let checks=0,weak=0;
  for(let k=0;k<8;k++){
   const event=cutBank(bank,reach);
   checks+=event.checkedCells;weak+=event.weakKg;
   for(const body of event.released){assert.ok(!ids.has(body.id));ids.add(body.id);}
   assert.ok(Math.abs(event.capKg-event.released.reduce((s,b)=>s+b.mass,0))<1e-5);
   const rain=depositLoad(bank);
   assert.ok(Math.abs(rain.available-rain.stored-rain.exported)<1e-6);
  }
  return {ids,checks,weak};
 };
 const a=history(short,2),b=history(long,10),zero=history(dry,0);
 assert.equal(zero.ids.size,0);assert.equal(zero.checks,0);
 assert.ok(b.checks>a.checks&&a.checks>0);
 assert.ok(b.ids.size>a.ids.size&&a.ids.size>0);
 assert.ok(b.weak>a.weak);
});

test('terminating cross-joints can leave a continuous bed along several metres of bank',async()=>{
 const {createBank}=await import('../experiments/hill-terrain/connected-bank.mjs');
 const span=resolution=>{
  const bank=createBank(resolution);
  return Math.max(...Array.from(bank.plates.values(),plate=>{
   const rows=plate.runs.map(run=>run.z);return (Math.max(...rows)-Math.min(...rows)+1)*bank.ground.dz;
  }));
 };
 assert.ok(span(49)>4.2,'a terminating joint may leave more than three nominal bays connected');
 assert.ok(Math.abs(span(49)-span(97))<=.31,'physical bed persistence survives grid refinement');
});
