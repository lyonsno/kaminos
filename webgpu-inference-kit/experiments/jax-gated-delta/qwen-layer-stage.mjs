// Trace with explicit arguments so a rejected trace cannot leave partially
// evaluated tensors. The caller's handles remain borrowed throughout.
export async function runQwenLayerStage(jax, fn, ...args) {
  const run = jax.jit(fn);
  const counts = new Map(jax.tree.leaves(args).map(array => [array, array.refCount]));
  let result;
  try {
    try {
      result = run(...args.map(jax.tree.ref));
    } catch (error) {
      // jax-js may reject while tracing, before consuming its argument refs.
      for (const [array,count] of counts) while (array.refCount > count) array.dispose();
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
