// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBank,cutBank,depositLoad} from '../experiments/hill-terrain/connected-bank.mjs';

test('fresh mobile fines cannot stand above adjacent open ground at a supercritical slope',()=>{
 const bank=createBank(49);
 cutBank(bank,2);
 const g=bank.ground,substrate=g.heights.slice();
 const rain=depositLoad(bank);
 let fill=0,maxExcess=0;
 for(let i=0;i<substrate.length;i++){
  const depth=g.heights[i]-substrate[i];
  assert.ok(depth>=-1e-5,'the storm may redistribute its load without lowering the underlying cut');
  fill+=depth*g.dx*g.dz*1600;
  if(depth<=1e-4)continue;
  for(const [j,run] of [[i+1,g.dx],[i-1,g.dx],[i+g.n,g.dz],[i-g.n,g.dz]]){
   if(j<0||j>=substrate.length||Math.abs(j%g.n-i%g.n)>1)continue;
   maxExcess=Math.max(maxExcess,g.heights[i]-g.heights[j]-run*bank.model.config.friction);
  }
 }
 assert.ok(Math.abs(fill-rain.stored)<.05,'the surface holds the reported sediment mass');
 assert.ok(Math.abs(rain.stored+rain.exported-rain.available)<1e-6);
 assert.ok(maxExcess<1e-4,'fresh fines stand '+maxExcess+' metres above their friction slope');
});
