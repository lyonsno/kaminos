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
