// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import terrace from '../experiments/causeway-terrace.experiment.mjs';

test('native framing follows the selected object and updates the reopenable recipe', async () => {
  let root, selected, view, saved, disposed;
  const host = {scene:{
    open:async()=>({
      attach:async object=>{root=object;return {id:'terrace',root};},
      setView:value=>(view=value), readView:()=>view, redraw(){},
      dispose:async()=>{disposed=true;},
    }),
    select:id=>{selected=id;},
  }};
  const instance=await terrace.create({host,record(){},updateInputs:inputs=>{saved=inputs;}});
  assert.equal(selected,'terrace');
  const original=view.target;
  root.position.set(2,3,4);
  instance.operations.frameJoint();
  assert.ok(view.target.every((value,i)=>Math.abs(value-original[i]-[2,3,4][i])<.001));
  assert.equal(saved.focus,'joint');
  assert.deepEqual(saved.view,view);
  assert.throws(()=>instance.operations.setRelief(0),/positive/);
  instance.operations.setRelief(31.25);
  const recipe=instance.operations.sourceRecipe();
  assert.equal(recipe.source.relief,.03125);
  assert.equal(recipe.source.terrace,1);
  assert.equal(recipe.fit.resolution,512);
  await instance.dispose();
  assert.equal(disposed,true);
});
