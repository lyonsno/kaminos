import assert from 'node:assert/strict';
import test from 'node:test';
import * as jax from '@jax-js/jax';
import {q4Fixture} from './q4-reference.mjs';
import {compare} from './reference.mjs';

const layout = {hiddenSize:64, intermediateSize:64, keyHeads:2, valueHeads:4, keyDim:4, valueDim:16, convKernel:4, epsilon:1e-6};
const dimensions = {qkv:[64,80], z:[64,64], a:[64,4], b:[64,4], out:[64,64], gate:[64,64], up:[64,64], down:[64,64]};
const np = jax.numpy;
const signal = (shape, phase, offset = 0) => np.array(Float32Array.from(
  {length:shape.reduce((a,b) => a*b)}, (_,i) => offset + 0.12*Math.sin((i+1)*0.31+phase),
)).reshape(shape);

test('full Qwen gated-delta forward and backward compose across chunk boundaries', async () => {
  const {createQwenGatedDeltaLayer} = await import('./qwen-gated-delta-layer.mjs');
  await jax.init('cpu');
  const hidden = signal([1,5,64],1);
  const carry = {history:signal([1,3,80],2), state:signal([1,4,4,16],3)};
  const seed = {hidden:signal(hidden.shape,4), history:signal(carry.history.shape,5), state:signal(carry.state.shape,6)};
  const factors = {}, adapters = {};
  const base = {projections:{}, inputNorm:signal([64],1,1), postNorm:signal([64],2,1),
    deltaNorm:signal([16],3,1), conv:signal([80,4],4), aLog:signal([4],5), dtBias:signal([4],6)};
  for (const [name,[columns,rows]] of Object.entries(dimensions)) {
    const f = q4Fixture({tokens:5, columns, rows, rank:2, alpha:2});
    factors[name] = {a:signal([2,columns],columns), b:signal([rows,2],rows)};
    adapters[name] = {rank:2};
    base.projections[name] = {packed:np.array(Uint32Array.from(f.base.packed)).reshape([rows,columns/8]),
      scales:np.array(Float32Array.from(f.base.scales,x => x*0.15)).reshape([rows,columns/64]),
      biases:np.array(Float32Array.from(f.base.biases,x => x*0.15)).reshape([rows,columns/64])};
  }
  const forward = createQwenGatedDeltaLayer(jax,layout,adapters,{implementation:'reference'});
  const owns = [hidden,carry,seed,base,factors];
  const leaves = jax.tree.leaves(owns);
  const counts = leaves.map(array => array.refCount);
  const run = async (hidden, carry, blockSize) => forward(hidden,carry,factors,base,{blockSize});
  const parts = [];
  const slices = [];
  try {
    const whole = await run(hidden,carry,5);
    parts.push(whole);
    slices.push(hidden.ref.slice([],[0,2]),hidden.ref.slice([],[2,5]));
    const first = await run(slices[0],carry,1);
    parts.push(first);
    const second = await run(slices[1],first.output,2);
    parts.push(second);
    const read = async a => Array.from(await a.ref.data());
    const check = async (a,b) => compare(await read(a),await read(b),{atol:6e-6,rtol:2e-4});
    const joined = np.concatenate([first.output.hidden.ref,second.output.hidden.ref],1);
    await check(joined,whole.output.hidden);
    joined.dispose();
    for (const name of ['history','state']) await check(second.output[name],whole.output[name]);
    assert.deepEqual(second.blocks,[2,1]);
    const total = await whole.backward(seed);
    const tailSeed = {...seed,hidden:seed.hidden.ref.slice([],[2,5])};
    const tail = await second.backward(tailSeed);
    tailSeed.hidden.dispose();
    const firstSeed = {hidden:seed.hidden.ref.slice([],[0,2]),history:tail.history,state:tail.state};
    const head = await first.backward(firstSeed);
    firstSeed.hidden.dispose();
    const hiddenGradient = np.concatenate([head.hidden.ref,tail.hidden.ref],1);
    await check(hiddenGradient,total.hidden);
    hiddenGradient.dispose();
    for (const name of ['state','history']) await check(head[name],total[name]);
    assert.equal(Object.keys(total.factors).length,8);
    for (const name of Object.keys(dimensions)) for (const field of ['a','b']) {
      const value = total.factors[name][field];
      const sum = head.factors[name][field].ref.add(tail.factors[name][field].ref);
      await check(sum,value);
      assert.ok((await read(value)).some(n => Math.abs(n)>1e-7), name+' '+field+' gradient');
      sum.dispose();
    }
    jax.tree.dispose([total,head,tail]);
  } finally {
    for (const part of parts) { part.dispose(); jax.tree.dispose(part.output); }
    jax.tree.dispose(slices);
    try { assert.deepEqual(leaves.map(array=>array.refCount),counts); }
    finally { jax.tree.dispose(owns); }
  }
});
