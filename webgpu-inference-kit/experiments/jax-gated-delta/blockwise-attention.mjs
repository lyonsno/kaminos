function timeSlice(array, start, end) {
  return array.ref.slice([], [start, end]);
}

function checkTensor(jax, name, tensor, shape, device) {
  if (tensor?.shape?.length !== shape.length || shape.some((n, i) => n !== tensor.shape[i])) {
    throw new Error('invalid attention ' + name + ' shape');
  }
  if (tensor.dtype !== jax.DType.Float32 || tensor.device !== device) {
    throw new Error('invalid attention ' + name + ' dtype or device');
  }
}

// Borrow FP32 [batch, time, heads, width] Q/K/V tensors. Return an owned output
// and a single-use backward pass. Retain Q/K/V, but replay a query block's
// scores from its key/value prefix instead of saving the scores for backward.
export async function blockwiseCausalAttention(jax, {q, k, v}, {blockSize}) {
  if (!Number.isSafeInteger(blockSize) || blockSize < 1) throw new Error('blockSize must be a positive integer');
  const [batch, tokens, heads, width] = q.shape;
  const kvHeads = k.shape[2];
  if (!(batch > 0 && tokens > 0 && heads > 0 && width > 0 && kvHeads > 0 && heads % kvHeads === 0)) {
    throw new Error('invalid grouped-query attention dimensions');
  }
  const device = q.device;
  const qShape = [batch, tokens, heads, width];
  const kvShape = [batch, tokens, kvHeads, width];
  checkTensor(jax, 'q', q, qShape, device);
  checkTensor(jax, 'k', k, kvShape, device);
  checkTensor(jax, 'v', v, kvShape, device);

  const np = jax.numpy;
  const source = {q: q.ref, k: k.ref, v: v.ref};
  const blocks = [];
  const blockInputs = (start, end) => ({
    q: timeSlice(source.q, start, end),
    k: timeSlice(source.k, 0, end),
    v: timeSlice(source.v, 0, end),
  });
  function attention({q, k, v}) {
    const queries = q.shape[1], keys = k.shape[1];
    // The local query row zero is absolute query position keys - queries.
    const mask = np.tri(queries, keys, keys - queries, {dtype: 'bool', device});
    return jax.nn.dotProductAttention(q, k, v, {mask});
  }

  const forward = jax.jit(attention);
  const outputs = [];
  let output;
  try {
    for (let start = 0; start < tokens;) {
      const end = Math.min(tokens, start + blockSize);
      const value = forward(blockInputs(start, end));
      outputs.push(value);
      await jax.blockUntilReady(value);
      blocks.push([start, end]);
      start = end;
    }
    output = np.concatenate(outputs.splice(0), 1);
  } catch (error) {
    jax.tree.dispose(outputs);
    jax.tree.dispose(source);
    throw error;
  } finally {
    forward.dispose();
  }

  let open = true;
  return {
    output,
    queryBlockSizes: Object.freeze(blocks.map(([start, end]) => end - start)),

    async backward(cotangent) {
      if (!open) throw new Error('attention inputs released');
      checkTensor(jax, 'cotangent', cotangent, qShape, device);
      open = false;

      const backward = jax.jit(jax.grad((block, ct) => attention(block).mul(ct).sum()));
      const addPrefix = jax.jit((full, prefix) => {
        const end = prefix.shape[1];
        if (end === tokens) return full.add(prefix);
        const head = timeSlice(full, 0, end).add(prefix);
        const tail = timeSlice(full, end, tokens);
        full.dispose();
        return np.concatenate([head, tail], 1);
      });
      const queryGradients = [];
      let keyGradient = np.zeros(kvShape, {device});
      let valueGradient = np.zeros(kvShape, {device});
      try {
        for (const [start, end] of blocks) {
          const grad = backward(blockInputs(start, end), timeSlice(cotangent, start, end));
          queryGradients.push(grad.q);
          try {
            const nextKey = addPrefix(keyGradient.ref, grad.k.ref);
            keyGradient.dispose();
            keyGradient = nextKey;
            const nextValue = addPrefix(valueGradient.ref, grad.v.ref);
            valueGradient.dispose();
            valueGradient = nextValue;
            await jax.blockUntilReady([grad.q, keyGradient, valueGradient]);
          } finally {
            jax.tree.dispose([grad.k, grad.v]);
          }
        }
        return {q: np.concatenate(queryGradients.splice(0), 1), k: keyGradient, v: valueGradient};
      } catch (error) {
        jax.tree.dispose([queryGradients, keyGradient, valueGradient]);
        throw error;
      } finally {
        backward.dispose();
        addPrefix.dispose();
        jax.tree.dispose(source);
      }
    },

    dispose() {
      if (open) {
        open = false;
        jax.tree.dispose(source);
      }
    },
  };
}
