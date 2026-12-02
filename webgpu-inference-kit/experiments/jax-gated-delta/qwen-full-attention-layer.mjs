import {blockwiseCausalAttention} from './blockwise-attention.mjs';
import {createQ4LoraProjection} from './q4-lora.mjs';

const preNames = ['q', 'k', 'v'];
const postNames = ['out', 'gate', 'up', 'down'];
export function projectionDimensions({hiddenSize, intermediateSize, queryHeads, kvHeads, headDim}) {
  const queryWidth = queryHeads * headDim, kvWidth = kvHeads * headDim;
  return {
    q: [hiddenSize, 2 * queryWidth], k: [hiddenSize, kvWidth], v: [hiddenSize, kvWidth],
    out: [queryWidth, hiddenSize], gate: [hiddenSize, intermediateSize], up: [hiddenSize, intermediateSize],
    down: [intermediateSize, hiddenSize],
  };
}

// One plain-text Qwen3.5 full-attention block. Projection bases and normalized
// RMS weights are frozen. Token positions are shared across the batch.
export function createQwenFullAttentionLayer(jax, layout, adapterLayouts, {implementation = 'packed-affine4'} = {}) {
  const {hiddenSize, intermediateSize, queryHeads, kvHeads, headDim, rotaryDim, ropeTheta, epsilon} = layout;
  if (![hiddenSize, intermediateSize, queryHeads, kvHeads, headDim, rotaryDim].every(n => Number.isSafeInteger(n) && n > 0)
      || queryHeads % kvHeads || rotaryDim % 2 || rotaryDim > headDim || !Number.isFinite(ropeTheta)
      || ropeTheta <= 0 || !Number.isFinite(epsilon) || epsilon <= 0) {
    throw new Error('invalid Qwen attention block layout');
  }
  const np = jax.numpy;
  const retain = jax.tree.ref;
  const select = (tree, names) => Object.fromEntries(names.map(name => [name, tree[name]]));
  const dimensions = projectionDimensions(layout);
  const projects = Object.fromEntries(Object.entries(dimensions).map(([name, [columns, rows]]) => [
    name, createQ4LoraProjection({...adapterLayouts[name], columns, rows}, {implementation, runtime: jax}),
  ]));
  function rms(x, weight) {
    const scale = np.sqrt(np.square(x.ref).mean(-1, {keepdims: true}).add(epsilon));
    return x.mul(weight).div(scale);
  }

  // Trace each stage with all resources as explicit arguments. A failed trace
  // cannot strand eager partial tensors. jax-js can reject before consuming its
  // argument refs, so roll back only the refs created by this synchronous call.
  async function runStage(fn, ...args) {
    const run = jax.jit(fn);
    const counts = new Map(jax.tree.leaves(args).map(array => [array, array.refCount]));
    let result;
    try {
      try {
        result = run(...args.map(retain));
      } catch (error) {
        for (const [array, count] of counts) while (array.refCount > count) array.dispose();
        throw error;
      }
      await jax.blockUntilReady(result);
      return result;
    } catch (error) {
      if (result) jax.tree.dispose(result);
      throw error;
    } finally {
      run.dispose();
    }
  }

  // Borrow hidden, factors, and base. The returned closure owns the retained
  // references and is used exactly once or disposed without backward.
  return async function forward(hidden, factors, base, {blockSize, positionOffset = 0}) {
    const [batch, tokens, width] = hidden.shape;
    if (hidden.shape.length !== 3 || !batch || !tokens || width !== hiddenSize || hidden.dtype !== jax.DType.Float32
        || !Number.isSafeInteger(positionOffset) || positionOffset < 0 || !Number.isSafeInteger(positionOffset + tokens - 1)
        || !Number.isSafeInteger(blockSize) || blockSize < 1) throw new Error('invalid Qwen layer input');
    const hiddenShape = [batch, tokens, width];
    const device = hidden.device;
    function checkTensor(name, tensor, shape, dtype = jax.DType.Float32) {
      if (tensor?.shape?.length !== shape.length || shape.some((size, axis) => tensor.shape[axis] !== size)) {
        throw new Error('invalid Qwen layer ' + name + ' shape');
      }
      if (tensor.dtype !== dtype || tensor.device !== device) throw new Error('invalid Qwen layer ' + name + ' dtype or device');
    }
    for (const [name, size] of [['inputNorm', width], ['postNorm', width], ['qNorm', headDim], ['kNorm', headDim]]) {
      checkTensor(name, base[name], [size]);
    }
    for (const [name, [columns, rows]] of Object.entries(dimensions)) {
      const {rank, groupSize = 64} = adapterLayouts[name];
      checkTensor(name + ' a', factors[name]?.a, [rank, columns]);
      checkTensor(name + ' b', factors[name]?.b, [rows, rank]);
      checkTensor(name + ' packed', base.projections[name]?.packed, [rows, columns / 8], jax.DType.Uint32);
      checkTensor(name + ' scales', base.projections[name]?.scales, [rows, columns / groupSize]);
      checkTensor(name + ' biases', base.projections[name]?.biases, [rows, columns / groupSize]);
    }
    const half = rotaryDim / 2;
    const angles = Float32Array.from({length: tokens * half}, (_, i) =>
      (positionOffset + Math.floor(i / half)) * ropeTheta ** (-(i % half) / half));
    const acquired = [];
    const own = array => (acquired.push(array), array);
    const retainOwned = tree => jax.tree.map(array => own(array.ref), tree);
    function trig(f) {
      const table = np.array(Float32Array.from(angles, f), {device});
      try {
        return own(table.reshape([1, tokens, 1, half]));
      } catch (error) {
        if (table.refCount) table.dispose();
        throw error;
      }
    }
    const project = (input, name, factors, weights) => {
      const size = input.shape.at(-1);
      return projects[name]({input: input.reshape([batch * tokens, size]), ...factors[name]}, weights[name])
        .reshape([batch, tokens, -1]);
    };
    function rotary(x, cos, sin) {
      const a = x.ref.slice([], [], [], [0, half]);
      const b = x.ref.slice([], [], [], [half, rotaryDim]);
      const first = a.ref.mul(cos.ref).sub(b.ref.mul(sin.ref));
      const second = b.mul(cos).add(a.mul(sin));
      if (rotaryDim === headDim) {
        x.dispose();
        return np.concatenate([first, second], -1);
      }
      return np.concatenate([first, second, x.slice([], [], [], [rotaryDim, headDim])], -1);
    }
    function prepare({hidden, factors}, {inputNorm, qNorm, kNorm, projections, cos, sin}) {
      const normalized = rms(hidden, inputNorm);
      const query = project(normalized.ref, 'q', factors, projections).reshape([batch, tokens, queryHeads, 2 * headDim]);
      const q = rotary(rms(query.ref.slice([], [], [], [0, headDim]), qNorm), cos.ref, sin.ref);
      const gate = query.slice([], [], [], [headDim, 2 * headDim]);
      const k = rotary(rms(project(normalized.ref, 'k', factors, projections).reshape([batch, tokens, kvHeads, headDim]), kNorm), cos, sin);
      const v = project(normalized, 'v', factors, projections).reshape([batch, tokens, kvHeads, headDim]);
      return {q, k, v, gate};
    }
    function finish({hidden, factors, gate, attention}, {postNorm, projections}) {
      const gated = attention.mul(jax.nn.sigmoid(gate)).reshape([batch, tokens, queryHeads * headDim]);
      const residual = hidden.add(project(gated, 'out', factors, projections));
      const normalized = rms(residual.ref, postNorm);
      const gateUp = project(normalized.ref, 'gate', factors, projections);
      const swiglu = gateUp.ref.mul(jax.nn.sigmoid(gateUp)).mul(project(normalized, 'up', factors, projections));
      return residual.add(project(swiglu, 'down', factors, projections));
    }
    let owned, early, preBase, postBase, prepared, attention, output;
    const late = () => ({
      hidden: owned.hidden, factors: select(owned.factors, postNames), gate: prepared.gate, attention: attention.output,
    });
    const release = () => {
      attention?.dispose();
      jax.tree.dispose([acquired, prepared, attention?.output].filter(Boolean));
    };
    try {
      const cos = trig(Math.cos), sin = trig(Math.sin);
      owned = {hidden: own(hidden.ref), factors: retainOwned(factors), base: retainOwned(base)};
      early = {hidden: owned.hidden, factors: select(owned.factors, preNames)};
      preBase = {...select(owned.base, ['inputNorm', 'qNorm', 'kNorm']), cos, sin,
        projections: select(owned.base.projections, preNames)};
      postBase = {postNorm: owned.base.postNorm, projections: select(owned.base.projections, postNames)};
      prepared = await runStage(prepare, early, preBase);
      attention = await blockwiseCausalAttention(jax, prepared, {blockSize});
      output = await runStage(finish, late(), postBase);
    } catch (error) {
      output?.dispose();
      release();
      throw error;
    }

    let open = true;
    return {
      output,
      queryBlockSizes: attention.queryBlockSizes,
      async backward(cotangent) {
        if (!open) throw new Error('Qwen layer inputs released');
        if (cotangent.shape.length !== 3 || cotangent.shape.some((n, i) => n !== hiddenShape[i])
            || cotangent.dtype !== jax.DType.Float32 || cotangent.device !== device) throw new Error('invalid Qwen layer cotangent');
        open = false;
        let post, qkv, pre, result;
        try {
          const lateGradient = jax.grad((input, base, ct) => finish(input, base).mul(ct).sum());
          post = await runStage(lateGradient, late(), postBase, cotangent);
          qkv = await attention.backward(post.attention);
          const earlyGradient = jax.grad((input, base, ct) => {
            const outputs = prepare(input, base);
            return outputs.q.mul(ct.q).sum().add(outputs.k.mul(ct.k).sum())
              .add(outputs.v.mul(ct.v).sum()).add(outputs.gate.mul(ct.gate).sum());
          });
          pre = await runStage(earlyGradient, early, preBase, {...qkv, gate: post.gate});
          result = {hidden: pre.hidden.ref.add(post.hidden.ref), factors: retain({...pre.factors, ...post.factors})};
          await jax.blockUntilReady(result);
          return result;
        } catch (error) {
          if (result) jax.tree.dispose(result);
          throw error;
        } finally {
          jax.tree.dispose([post, qkv, pre].filter(Boolean));
          release();
        }
      },
      dispose() {
        if (open) {
          open = false;
          release();
        }
      },
    };
  };
}
