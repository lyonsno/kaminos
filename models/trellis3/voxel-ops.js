// F32 ops for one fixed-shape TRELLIS.3 route. All storage belongs to the Kit runtime.
import {
  WEBGPU_BUFFER_USAGE as U, createLinearDispatch, createWebGpuFlashAttentionShader,
  flashAttentionParams, flashAttentionDispatch,
} from '../../webgpu-inference-kit/src/core.js';
import {
  createWebGpuTiledGemmShader, tiledGemmTileShape,
} from '../../webgpu-inference-kit/src/tiled-gemm-kernel.js';

export function checkedF32(name, data, size) {
  if (!(data instanceof Float32Array) || data.length !== size || !data.every(Number.isFinite)) {
    throw new Error(`${name} requires ${size} finite f32 values`);
  }
  return data;
}

// Lower the very same graph for device preflight and for execution. Inputs,
// checkpoint tensors and values crossing a segment survive repeated dispatch.
// Only reuse temporary storage after its last reader in a single segment.
export function voxelOps(limits) {
  const weights = new Map();
  const tensors = [];
  const segments = [];
  let passes = [];
  let runtime;

  function tensor(name, size, data) {
    if (!Number.isSafeInteger(size * 4) || size <= 0) throw new Error('invalid size for ' + name);
    const t = { name, size, data };
    tensors.push(t);
    return t;
  }

  function parameter(name, ...shape) {
    if (!weights.has(name)) {
      const t = tensor(name, shape.reduce((x, y) => x * y));
      t.weightShape = shape;
      weights.set(name, t);
    }
    return weights.get(name);
  }

  function pass(name, code, inputs, output, dispatch, params) {
    const index = passes.length;
    for (const t of Object.values(inputs)) {
      if (t.writer === passes) t.last = index;
      else t.shared = true;
    }
    output.writer = passes;
    passes.push({ name, code, inputs, output, dispatch, params });
    return output;
  }

  function segment() {
    const recorded = passes;
    segments.push(recorded);
    passes = [];
    return async schedulerInvocation => {
      for (const p of recorded) {
        await runtime.runKernel(p.kernel, { stage: p.name, dispatch: p.dispatch, schedulerInvocation,
          yieldAfter: p === recorded.at(-1) });
      }
    };
  }

  function plan() {
    const free = new Map();
    for (const group of segments) {
      for (const [i, p] of group.entries()) {
        const out = p.output;
        if (!out.shared && out.last != null) out.slot = free.get(out.size)?.pop() ?? out;
        for (const t of new Set(Object.values(p.inputs))) {
          if (t.shared || t.last !== i) continue;
          if (!free.has(t.size)) free.set(t.size, []);
          free.get(t.size).push(t.slot);
        }
      }
    }
    const bytes = list => list.reduce((sum, t) => sum + t.size * 4, 0);
    const activations = tensors.filter(t => !t.weightShape);
    const largest = tensors.reduce((a, b) => a.size >= b.size ? a : b);
    return {
      parameters: Object.fromEntries([...weights].map(([k, t]) => [k, t.weightShape])),
      weightBytes: bytes([...weights.values()]),
      activationBytes: bytes(activations.filter(t => !t.slot || t.slot === t)),
      unsharedActivationBytes: bytes(activations),
      largestBinding: largest.name, largestBindingBytes: largest.size * 4,
    };
  }

  function bind(deviceRuntime, weight) {
    runtime = deviceRuntime;
    for (const t of tensors) {
      if (t.slot && t.slot !== t) {
        t.gpu = t.slot.gpu;
        continue;
      }
      const { name, size, weightShape } = t;
      let data = t.data;
      if (weightShape) {
        const w = weight(name);
        if (!Array.isArray(w?.shape) || w.shape.length !== weightShape.length ||
            weightShape.some((d, i) => d !== w.shape[i])) {
          throw new Error(`${name} expected shape [${weightShape}]`);
        }
        data = checkedF32(name, w.data, size);
      }
      t.gpu = runtime.createTensor({ name, shape: [size], dtype: 'f32',
        usage: U.storage | U.copyDst | U.copySrc });
      if (data) runtime.uploadTensor(t.gpu, data);
    }
    for (const group of segments) {
      for (const p of group) {
        const { name, code, inputs, output, params } = p;
        const bindings = Object.entries(inputs).map(([name, t]) => ({
          name, resource: t.gpu, access: 'read-only-storage',
        }));
        bindings.push({ name: 'out', resource: output.gpu, access: 'storage' });
        if (params) {
          const buffer = runtime.createBuffer({ label: name, size: params.byteLength, usage: U.uniform | U.copyDst });
          runtime.writeBuffer(buffer, params);
          bindings.push({ name: 'params', type: 'uniform', resource: { buffer } });
        }
        p.kernel = runtime.defineComputeKernel({ name, code, bindings });
      }
    }
  }

  function map(name, inputs, count, body, output = tensor(name, count)) {
    const vars = Object.keys(inputs).map((v, i) =>
      `@group(0) @binding(${i}) var<storage, read> ${v}: array<f32>;`);
    const code = `${vars.join('\n')}
@group(0) @binding(${vars.length}) var<storage, read_write> y: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let i = gid.x + gid.y * grid.x * 64u;
  if (i >= ${count}u) { return; }
  ${body}
}`;
    return pass(name, code, inputs, output, createLinearDispatch(count, {
      maxWorkgroupsPerDimension: limits?.maxComputeWorkgroupsPerDimension,
    }));
  }

  // Torch weights are [out, in]. The B strides preserve that layout on device.
  function linear(name, x, m, k, n, silu = false) {
    const inputs = { x, w: parameter(name + '.weight', n, k), b: parameter(name + '.bias', n) };
    const params = new Uint32Array([m, n, k, 0, 0, k, 1, 0, 0, 1, k, 0, 0, n, 1, 0, 0, 0, 0, 0]);
    new Float32Array(params.buffer)[3] = 1;
    const code = createWebGpuTiledGemmShader({ bNContiguous: false, biasN: true,
      activation: silu ? { expression: 'value / (1.0 + exp(-value))' } : null });
    const { bm, bn } = tiledGemmTileShape();
    return pass(silu ? 'linear-silu' : 'linear', code, inputs, tensor(name, m * n),
      [Math.ceil(n / bn), Math.ceil(m / bm)], params);
  }

  function attention(q, k, v, queryTokens, keyTokens, heads, headDim) {
    return pass('flash-attention', createWebGpuFlashAttentionShader({ headDim }),
      { q, k, v }, tensor('attention', queryTokens * heads * headDim),
      flashAttentionDispatch({ queryCount: queryTokens, heads }),
      flashAttentionParams({ queryTokens, keyTokens, heads, headDim }));
  }

  return { tensor, parameter, segment, map, linear, attention, plan, bind };
}
