// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
const mod=await import('../src/viewport-comparison.mjs').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return {};throw e;});

test('each pane copies the corresponding native center pixels, including odd framebuffer sizes',()=>{
  assert.equal(typeof mod.comparisonCrops,'function','need one crop mapping for the final frame and picking');
  for(const width of [3,4,10,1023,1024,1711]){
    const crops=mod.comparisonCrops(width,3);
    let used=0;
    for(const c of crops){
      assert.equal(c.left,used);used+=c.width;
      assert.ok(Math.abs((c.source+c.width/2)-width/2)<=.5);
      for(const i of [0,c.width-1])assert.equal(mod.nativePixelX(crops,c.left+i),c.source+i);
    }
    assert.equal(used,width);
  }
});
