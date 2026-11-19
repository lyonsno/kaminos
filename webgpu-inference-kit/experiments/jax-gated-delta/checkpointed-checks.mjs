import {arrays} from './checks.mjs';
import {checkpointedGatedDelta} from './checkpointed-recurrence.mjs';
import {compare, cotangents, finiteDifference, fixture, reference} from './reference.mjs';

const makeFixture = () => fixture({batch: 2, steps: 5, heads: 2, keys: 3, values: 2});

export function validateCheckpointedResult(result, {nonce, vendor}) {
  if (result?.nonce !== nonce) throw new Error('stale checkpointed recurrence run');
  if (result.backend?.effective !== 'webgpu' || result.backend.vendor?.toLowerCase() !== vendor.toLowerCase()) {
    throw new Error('wrong checkpointed recurrence backend or vendor');
  }
  const f = makeFixture();
  if (JSON.stringify(result.blocks) !== '[2,2,1]' || result.checkpointBytes !== 3 * f.data.state.length * 4) {
    throw new Error('checkpointed recurrence block or retained-state mismatch');
  }
  for (const [observed, expected] of [[result.values, reference(f)], [result.gradients, finiteDifference(f)]]) {
    for (const [name, want] of Object.entries(expected)) {
      if (!Array.isArray(observed?.[name])) throw new Error('missing checkpointed recurrence field ' + name);
      compare(observed[name], want);
    }
  }
  return result;
}

export async function runCheckpointedChecks(jax, backend) {
  const f = makeFixture();
  const input = arrays(jax, f);
  let run, ct;
  const read = async array => {
    if (array.device !== backend) throw new Error('checkpointed recurrence result on wrong backend');
    return Array.from(await array.data());
  };
  try {
    run = await checkpointedGatedDelta(jax, input, {blockSize: 2});
    const expected = cotangents(f);
    ct = Object.fromEntries(['output', 'state'].map(name => [
      name, jax.numpy.array(new Float32Array(expected[name])).reshape(run[name].shape),
    ]));
    const values = {output: await read(run.output.ref), state: await read(run.state.ref)};
    const gradients = {};
    for (const [name, value] of Object.entries(await run.backward(ct))) {
      gradients[name] = await read(value);
    }
    return {blocks: run.blocks, checkpointBytes: run.checkpointBytes, values, gradients};
  } finally {
    if (ct) jax.tree.dispose(ct);
    if (run) {
      run.dispose();
      jax.tree.dispose([run.output, run.state]);
    }
    jax.tree.dispose(input);
  }
}
