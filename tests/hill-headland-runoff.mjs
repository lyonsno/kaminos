// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {formDippingWatershed} from '../experiments/hill-terrain/watershed-dip.mjs';
import {formationConfig} from '../experiments/hill-terrain/formation.mjs';

// A single south-draining grade crossing a resistant cap. At one erosive
// event some neighbouring columns lose support while the rest of the bed stays put.
export function fixture(){
 const config=formationConfig({resolution:65,width:3,length:3,incision:.25}),n=config.resolution,state=new Float64Array(4*n*n);
 for(let z=0;z<n;z++)for(let x=0;x<n;x++){
  const X=-6+12*x/(n-1),Z=-6+12*z/(n-1),top=3.25-Math.tan(Math.PI/15)*X;
  state[4*(z*n+x)]=(X<0?top-.03:1.8-.22*Z+.08*X)/4;
 }
 return {config,state};
}

test('the cut stops at its first failure and carries the spatial fine inventory into the following storm',()=>{
 const {ground,account,model}=formDippingWatershed(fixture(),{dipDegrees:12,stage:'first-release'});
 assert.ok(account.forcing.episodes>=1);
 assert.ok(model.bodies.length>0 && model.bodies.every(b=>!b.anchored));
 for(const [unit,a] of Object.entries(account.sources)){
  assert.equal(ground.pendingFines[unit].length,ground.n**2);
  assert.ok(Math.abs(ground.pendingFines[unit].reduce((s,v)=>s+v,0)-a.fineInTransit)<1e-7);
 }
});
