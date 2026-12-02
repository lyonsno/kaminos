// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRegionState} from '../earth-gpu/regions.mjs';
import {createRegionSolver} from '../earth-gpu/region-solver.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

test('initially free grit acquires one reciprocal attachment under compression and releases when pulled clear',async()=>{
  await withKaminosGpu(async ({device})=>{
    const state=makeRegionState({compaction:true,mixing:true,worked:true,gritCount:272,samplesPerRegion:8});
    const grain=0, pair=state.attachments[3].body;
    const link=state.bindings[grain];
    const solver=await createRegionSolver({device,state,iterations:2,gravity:0});
    try{
      const snapshot=async()=>{
        const current=await solver.capture();
        const links=new Uint32Array(current.linkWords.buffer);
        return {current,owner:links[link*16+1],attached:links[link*16+6],releases:links[link*16+7]};
      };
      const place=position=>device.queue.writeBuffer(solver.bodies,grain*96,new Float32Array([...position,state.floats[3],0,0,0,1,0,0,0,state.floats[11]]));
      const tick=async()=>{
        assert.ok(solver.advance());
        await solver.wait();
        return snapshot();
      };
      let live=await snapshot();
      assert.equal(live.attached,0);
      for(let step=0;step<18&&!live.attached;step++){
        const f=live.current.floats;
        place([f[pair*24],f[pair*24+1]+state.floats[11]*.63+f[pair*24+11],f[pair*24+2]]);
        live=await tick();
      }
      assert.equal(live.attached,1,'sustained contact acquires previously free grit');
      assert.ok(live.owner>=state.mobileCount&&live.owner<state.grainCount);
      place([.013,.02,.007]);
      live=await tick();
      assert.equal(live.attached,0,'stretch beyond the capture envelope releases a grain');
      assert.equal(live.releases,1);
      assert.equal(live.current.floats[grain*24+23],state.floats[grain*24+23]);
    }finally{
      solver.dispose();
    }
  });
});
