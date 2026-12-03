// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
const sampling=await import('../experiments/coating-field/angular-sampling.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return {};throw e;});
test('two-dimensional training and withheld directions use distinct downward unit rays through the given site',()=>{
  assert.ok(sampling.training,'a two-angle design is available');
  const {training,held,rayAt}=sampling;
  assert.equal(training.length,13);
  const seen=new Set();
  for(const {direction} of [...training,...held]){
    const [x,y,z]=direction;
    assert.ok(Math.abs(Math.hypot(x,y,z)-1)<1e-8 && y<0);
    const id=direction.map(v=>v.toFixed(5)).join(',');
    assert.ok(!seen.has(id));seen.add(id);
    const {origin}=rayAt(.35,-.12,direction);
    const t=-origin[1]/y;
    assert.ok(Math.abs(origin[0]+t*x-.35)<1e-9 && Math.abs(origin[2]+t*z+.12)<1e-9);
  }
  assert.equal(training.filter(v=>v.legacyTilt!==undefined).length,3);
});
test('six learned terms recover an off-center peak and distinguish equal-X rays',async()=>{
  const f=await import('../experiments/coating-field/curved-fit.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return {};throw e;});
  assert.equal(typeof f.fitDirections,'function','curved model is available');
  const value=([x,,z])=>.6-.25*(x-.22)**2-.35*(z+.15)**2+.07*x*z;
  const geometry=new Float32Array([0,0,0,0,0,0,0,0]);
  const rows=sampling.training.map(({direction})=>({direction,geometry,labels:[0,1,2].map(()=>Float32Array.from([1,1,1],()=>value(direction)))}));
  const model=f.fitDirections(rows);
  for(const {direction} of sampling.held){
    const rgb=f.queryCurved(model,[0,0,0,0],direction,0);assert.ok(Math.abs(rgb[0]-value(direction))<.002);
  }
  const v=z=>f.queryCurved(model,[0,0,0,0],[.2,-Math.sqrt(.96-z*z),z],0)[0];
  assert.ok(v(-.15)>v(.4) && v(-.15)>v(-.5));
});
test('capture directions tolerate numeric transport precision and reject a changed direction',async()=>{
  const {matchesDirections}=await import('../experiments/coating-field/angular-sampling.mjs');
  for(const perturbation of [1e-15,.01]){
    const values=structuredClone(sampling.training);
    values[3].direction[0]+=perturbation;
    assert.equal(matchesDirections(values,sampling.training),perturbation<1e-9);
  }
});
test('an actual background ray contributes no coefficients to an enamel owner',async()=>{
  const {fitDirections}=await import('../experiments/coating-field/curved-fit.mjs');
  const geometry=new Float32Array([-1,0,0,0,-1,0,0,0,0,0,0,0,0,0,0,0]);
  const records=sampling.training.map(({direction})=>({direction,geometry,labels:Array.from({length:3},()=>new Float32Array([9,9,9,.3,.4,.5]))}));
  assert.deepEqual([...fitDirections(records).owners.keys()],[0]);
});
