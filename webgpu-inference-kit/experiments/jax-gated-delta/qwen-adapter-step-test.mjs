import assert from 'node:assert/strict';
import test from 'node:test';
import * as jax from '@jax-js/jax';
import {qwenLayerFixture} from './qwen-layer-checks.mjs';
import {createQwenFullAttentionLayer} from './qwen-full-attention-layer.mjs';

test('a masked next-token update through the final Qwen block lowers its objective', async () => {
  const {qwenOutputLossAndGradient} = await import('./qwen-output-loss.mjs');
  const {adamWTreeUpdate} = await import('./adamw.mjs');
  await jax.init('cpu');
  const np = jax.numpy;
  const {layout, hidden, cotangent, factors, base, adapters, dense, tensor} = qwenLayerFixture(jax, 'cpu');
  const width = layout.hiddenSize, vocab = 11;
  const head = tensor(Array.from({length: vocab * width}, (_,i) => Math.sin(i * 0.17)), [vocab, width]);
  const norm = np.ones([width]);
  const labels = [3, 7, -100, 5, 10];
  const options = {vocabSize: vocab, tileRows: 4,
    loadTile: (start,end) => head.ref.slice([start,end], []),
    project: (x,rows) => np.matmul(x,rows.transpose())};
  const forward = createQwenFullAttentionLayer(jax, layout, adapters, {implementation: 'reference'});
  const run = async params => {
    const block = await forward(hidden, params, base, {blockSize: 2});
    try {
      const result = await qwenOutputLossAndGradient(jax, block.output, norm, layout.epsilon, labels, options);
      try {
        assert.equal(result.supervisedTokens, 4);
        return {loss: result.loss, grads: await block.backward(result.hiddenGradient)};
      } finally {
        result.hiddenGradient.dispose();
      }
    } finally {
      block.output.dispose();
      block.dispose();
    }
  };
  const optimizer = {learningRate: 0.001, beta1: 0.9, beta2: 0.999, epsilon: 1e-8, weightDecay: 0.01};
  const update = jax.jit((p,m,v,g,c1,c2) => adamWTreeUpdate(jax,p,m,v,g,c1,c2,optimizer));
  let before, updated, after;
  try {
    before = await run(factors);
    updated = update(jax.tree.ref(factors), jax.tree.map(a=>np.zeros(a.shape),factors),
      jax.tree.map(a=>np.zeros(a.shape),factors), jax.tree.ref(before.grads.factors),
      np.array(1-optimizer.beta1),np.array(1-optimizer.beta2));
    after = await run(updated.params);
    assert.ok(after.loss < before.loss, 'loss '+before.loss+' -> '+after.loss);
    assert.equal(jax.tree.leaves(updated.params).length,14);
    for(const a of jax.tree.leaves(updated.v)) {
      const values = await a.ref.data();
      assert.ok(values.every(Number.isFinite) && values.some(x => x>0));
    }
    console.log('one-block vocabulary loss before/after AdamW', before.loss, after.loss);
  } finally {
    update.dispose();
    jax.tree.dispose([hidden,cotangent,factors,base,dense,head,norm,before?.grads,after?.grads,updated]);
  }
});

test('batched final RMS normalization sends the masked dense objective gradient to each hidden row', async () => {
  const {qwenOutputLossAndGradient} = await import('./qwen-output-loss.mjs');
  await jax.init('cpu');
  const np = jax.numpy;
  const input = [0.2,-0.5,0.9,1.1,0.1,0.3,-1,0.25];
  const gains = [1.3,0.7], rows = [[0.25,1],[-0.5,0.3],[0.7,-0.1]];
  const labels = [0,1,-100,2], epsilon = 1e-4;
  function objective(values) {
    let loss = 0;
    labels.forEach((label,t) => {
      if (label === -100) return;
      const pair = values.slice(t*2,t*2+2);
      const rms = Math.sqrt((pair[0]**2 + pair[1]**2)/2 + epsilon);
      const scores = rows.map(row => row.reduce((sum,w,i) => sum + w*gains[i]*pair[i]/rms,0));
      loss += Math.log(scores.reduce((sum,s) => sum+Math.exp(s),0))-scores[label];
    });
    return loss/3;
  }
  const hidden = np.array(input).reshape([2,2,2]), norm = np.array(gains);
  let result;
  try {
    result = await qwenOutputLossAndGradient(jax,hidden,norm,epsilon,labels,{vocabSize:3,tileRows:2,
      loadTile:(start,end)=>np.array(rows.slice(start,end)), project:(x,w)=>np.matmul(x,w.transpose())});
    assert.deepEqual(result.hiddenGradient.shape,[2,2,2]);
    assert.ok(Math.abs(result.loss-objective(input)) < 1e-6);
    const gradient = await result.hiddenGradient.ref.data();
    for (let i=0; i<input.length; i++) {
      const plus = [...input], minus = [...input], h = 1e-5;
      plus[i] += h;
      minus[i] -= h;
      assert.ok(Math.abs(gradient[i]-(objective(plus)-objective(minus))/(2*h)) < 1e-5);
    }
  } finally {
    jax.tree.dispose([hidden,norm,result?.hiddenGradient]);
  }
});
