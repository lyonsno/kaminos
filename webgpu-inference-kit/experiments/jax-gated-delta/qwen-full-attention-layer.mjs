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
  const retain = tree => jax.tree.map(x => x.ref, tree);
  const select = (tree, names) => retain(Object.fromEntries(names.map(name => [name, tree[name]])));
  const projects = Object.fromEntries(Object.entries(projectionDimensions(layout)).map(([name, [columns, rows]]) => [
    name, createQ4LoraProjection({...adapterLayouts[name], columns, rows}, {implementation, runtime: jax}),
  ]));
  function rms(x, weight) {
    const scale = np.sqrt(np.square(x.ref).mean(-1, {keepdims: true}).add(epsilon));
    return x.mul(weight).div(scale);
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
    for (const [name, size] of [['inputNorm', width], ['postNorm', width], ['qNorm', headDim], ['kNorm', headDim]]) {
      const weight = base[name];
      if (weight?.shape.length !== 1 || weight.shape[0] !== size || weight.dtype !== jax.DType.Float32 || weight.device !== device) {
        throw new Error('invalid Qwen layer ' + name);
      }
    }
    const half = rotaryDim / 2;
    const angles = Float32Array.from({length: tokens * half}, (_, i) =>
      (positionOffset + Math.floor(i / half)) * ropeTheta ** (-(i % half) / half));
    const trig = f => np.array(Float32Array.from(angles, f), {device}).reshape([1, tokens, 1, half]);
    const owned = {hidden: hidden.ref, factors: retain(factors), base: retain(base), cos: trig(Math.cos), sin: trig(Math.sin)};
    const project = (input, name, factors) => {
      const size = input.shape.at(-1);
      return projects[name]({input: input.reshape([batch * tokens, size]), ...factors[name]}, retain(owned.base.projections[name]))
        .reshape([batch, tokens, -1]);
    };
    function rotary(x) {
      const a = x.ref.slice([], [], [], [0, half]);
      const b = x.ref.slice([], [], [], [half, rotaryDim]);
      const first = a.ref.mul(owned.cos.ref).sub(b.ref.mul(owned.sin.ref));
      const second = b.mul(owned.cos.ref).add(a.mul(owned.sin.ref));
      if (rotaryDim === headDim) {
        x.dispose();
        return np.concatenate([first, second], -1);
      }
      return np.concatenate([first, second, x.slice([], [], [], [rotaryDim, headDim])], -1);
    }
    function prepare({hidden, factors}) {
      const normalized = rms(hidden, owned.base.inputNorm.ref);
      const query = project(normalized.ref, 'q', factors).reshape([batch, tokens, queryHeads, 2 * headDim]);
      const q = rotary(rms(query.ref.slice([], [], [], [0, headDim]), owned.base.qNorm.ref));
      const gate = query.slice([], [], [], [headDim, 2 * headDim]);
      const k = rotary(rms(project(normalized.ref, 'k', factors).reshape([batch, tokens, kvHeads, headDim]), owned.base.kNorm.ref));
      const v = project(normalized, 'v', factors).reshape([batch, tokens, kvHeads, headDim]);
      return {q, k, v, gate};
    }
    function finish({hidden, factors, gate, attention}) {
      const gated = attention.mul(jax.nn.sigmoid(gate)).reshape([batch, tokens, queryHeads * headDim]);
      const residual = hidden.add(project(gated, 'out', factors));
      const normalized = rms(residual.ref, owned.base.postNorm.ref);
      const gateUp = project(normalized.ref, 'gate', factors);
      const swiglu = gateUp.ref.mul(jax.nn.sigmoid(gateUp)).mul(project(normalized, 'up', factors));
      return residual.add(project(swiglu, 'down', factors));
    }
    const early = () => ({hidden: owned.hidden.ref, factors: select(owned.factors, preNames)});
    const late = () => ({
      hidden: owned.hidden.ref, factors: select(owned.factors, postNames), gate: prepared.gate.ref, attention: attention.output.ref,
    });
    let prepared, attention, output;
    const release = () => {
      attention?.dispose();
      jax.tree.dispose([owned, prepared, attention?.output].filter(Boolean));
    };
    try {
      prepared = prepare(early());
      attention = await blockwiseCausalAttention(jax, prepared, {blockSize});
      output = finish(late());
      await jax.blockUntilReady(output);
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
          post = jax.grad(input => finish(input).mul(cotangent.ref).sum())(late());
          qkv = await attention.backward(post.attention);
          pre = jax.grad(input => {
            const outputs = prepare(input);
            return outputs.q.mul(qkv.q.ref).sum().add(outputs.k.mul(qkv.k.ref).sum())
              .add(outputs.v.mul(qkv.v.ref).sum()).add(outputs.gate.mul(post.gate.ref).sum());
          })(early());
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
