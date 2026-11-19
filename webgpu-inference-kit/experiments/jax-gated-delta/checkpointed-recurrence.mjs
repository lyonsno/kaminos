import {gatedDeltaSequence, validateGatedDeltaShapes} from './recurrence.mjs';

const sequenceFields = ['q', 'k', 'v', 'logDecay', 'beta'];
const inputFields = [...sequenceFields, 'state'];

function timeSlice(array, start, end) {
  return array.ref.slice([], [start, end]);
}

function validateArray(jax, name, array, shape, device) {
  if (!array || array.shape.length !== shape.length || shape.some((n, i) => n !== array.shape[i])) {
    throw new Error('invalid ' + name + ' shape');
  }
  if (array.dtype !== jax.DType.Float32 || array.device !== device) {
    throw new Error('invalid ' + name + ' dtype or device');
  }
}

// Borrow input arrays and return owned outputs. The single-use backward closure
// borrows its two cotangents and releases its saved inputs and block entries.
// Dispose an unused closure explicitly. This host loop is not itself jittable.
export async function checkpointedGatedDelta(jax, inputs, {blockSize}) {
  if (!Number.isSafeInteger(blockSize) || blockSize < 1) {
    throw new Error('blockSize must be a positive integer');
  }
  const {B, T, H, K, V} = validateGatedDeltaShapes(inputs);
  const device = inputs.state.device;
  for (const name of inputFields) validateArray(jax, name, inputs[name], inputs[name].shape, device);

  const np = jax.numpy;
  const stateShape = [B, H, K, V];
  const outputShape = [B, T, H, V];
  const source = Object.fromEntries(sequenceFields.map(name => [name, inputs[name].ref]));
  const sizes = [];
  const entries = [];
  const outputs = [];
  const sequence = block => gatedDeltaSequence(block, np);
  const forwardBlock = jax.jit(sequence);
  let state = inputs.state.ref;
  const blockInputs = (start, end, entry) => ({
    ...Object.fromEntries(sequenceFields.map(name => [name, timeSlice(source[name], start, end)])),
    state: entry.ref,
  });
  const release = () => {
    jax.tree.dispose(entries);
    jax.tree.dispose(source);
  };

  let output;
  try {
    for (let start = 0; start < T;) {
      const end = start + Math.min(blockSize, T - start);
      entries.push(state);
      state = null;
      const block = forwardBlock(blockInputs(start, end, entries.at(-1)));
      state = block.state;
      outputs.push(block.output);
      sizes.push(end - start);
      // Do not carry a chain of pending dispatches across sequence blocks.
      await jax.blockUntilReady(block);
      start = end;
    }
    output = outputs.length ? np.concatenate(outputs.splice(0), 1) : np.zeros(outputShape, {device});
  } catch (error) {
    if (state) state.dispose();
    jax.tree.dispose(outputs);
    release();
    throw error;
  } finally {
    forwardBlock.dispose();
  }

  let open = true;
  return {
    output,
    state,
    blocks: Object.freeze(sizes),
    checkpointBytes: entries.reduce((bytes, entry) => bytes + entry.size * 4, 0),

    async backward(cotangent) {
      if (!open) throw new Error('recurrence checkpoints released');
      validateArray(jax, 'output cotangent', cotangent.output, outputShape, device);
      validateArray(jax, 'state cotangent', cotangent.state, stateShape, device);
      open = false;

      const backwardBlock = jax.jit(jax.grad((block, ct) => {
        const primal = sequence(block);
        return primal.output.mul(ct.output).sum().add(primal.state.mul(ct.state).sum());
      }));
      const parts = Object.fromEntries(sequenceFields.map(name => [name, []]));
      let stateGradient = cotangent.state.ref;
      let end = T;
      try {
        for (let i = sizes.length - 1; i >= 0; i--) {
          const start = end - sizes[i];
          const ct = {output: timeSlice(cotangent.output, start, end), state: stateGradient};
          stateGradient = null;
          const grad = backwardBlock(blockInputs(start, end, entries[i]), ct);
          stateGradient = grad.state;
          for (const name of sequenceFields) parts[name].push(grad[name]);
          await jax.blockUntilReady(grad);
          entries.pop().dispose();
          end = start;
        }
        return {
          ...Object.fromEntries(sequenceFields.map(name => [
            name,
            sizes.length ? np.concatenate(parts[name].splice(0).reverse(), 1)
              : np.zeros(source[name].shape, {device}),
          ])),
          state: stateGradient,
        };
      } catch (error) {
        if (stateGradient) stateGradient.dispose();
        jax.tree.dispose(parts);
        throw error;
      } finally {
        backwardBlock.dispose();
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
}
